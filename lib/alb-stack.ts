import { Stack, type StackProps, Duration, CfnOutput } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import type { Construct } from 'constructs';

interface AlbStackProps extends StackProps {
  vpc: ec2.Vpc;
  sgAlb: ec2.SecurityGroup;
  backendService: ecs.FargateService;
  gatewayService: ecs.FargateService;
  frontendService: ecs.FargateService;
  whatsappService: ecs.FargateService;
  // Opcional: si hay dominio configurado se adjunta un certificado ACM.
  domainName?: string;
}

export class AlbStack extends Stack {
  readonly alb: elbv2.ApplicationLoadBalancer;
  readonly httpsListener: elbv2.ApplicationListener;

  constructor(scope: Construct, id: string, props: AlbStackProps) {
    super(scope, id, props);

    // ── ALB ────────────────────────────────────────────────────────────────
    this.alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: props.vpc,
      internetFacing: true,
      securityGroup: props.sgAlb,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
    });

    // ── Target Groups ──────────────────────────────────────────────────────
    const makeTg = (name: string, port: number, healthPath: string) =>
      new elbv2.ApplicationTargetGroup(this, `Tg-${name}`, {
        vpc: props.vpc,
        port,
        protocol: elbv2.ApplicationProtocol.HTTP,
        targetType: elbv2.TargetType.IP,
        healthCheck: {
          path: healthPath,
          interval: Duration.seconds(30),
          healthyThresholdCount: 2,
          unhealthyThresholdCount: 3,
        },
        deregistrationDelay: Duration.seconds(30),
      });

    const tgBackend = makeTg('backend', 3000, '/health');
    const tgGateway = makeTg('gateway', 8080, '/health');
    const tgFrontend = makeTg('frontend', 3001, '/');
    const tgWhatsapp = makeTg('whatsapp', 9002, '/');

    props.backendService.attachToApplicationTargetGroup(tgBackend);
    props.gatewayService.attachToApplicationTargetGroup(tgGateway);
    props.frontendService.attachToApplicationTargetGroup(tgFrontend);
    props.whatsappService.attachToApplicationTargetGroup(tgWhatsapp);

    // ── Listeners ──────────────────────────────────────────────────────────

    // HTTP → HTTPS redirect (si hay dominio/certificado) o directo al frontend
    const httpListener = this.alb.addListener('HttpListener', {
      port: 80,
      defaultAction: props.domainName
        ? elbv2.ListenerAction.redirect({ protocol: 'HTTPS', port: '443', permanent: true })
        : elbv2.ListenerAction.forward([tgFrontend]),
    });

    if (props.domainName) {
      // Certificado ACM wildcard via DNS validation.
      // IMPORTANTE: el dominio debe existir y se debe validar manualmente
      // la primera vez (ACM crea registros CNAME en el DNS).
      const cert = new acm.Certificate(this, 'Cert', {
        domainName: props.domainName,
        subjectAlternativeNames: [`*.${props.domainName}`],
        validation: acm.CertificateValidation.fromDns(),
      });

      this.httpsListener = this.alb.addListener('HttpsListener', {
        port: 443,
        certificates: [cert],
        defaultAction: elbv2.ListenerAction.forward([tgFrontend]),
      });

      // Rutas por host header — orden: más específico primero (prioridad baja = alta)
      this.httpsListener.addAction('RouteBackend', {
        priority: 10,
        conditions: [elbv2.ListenerCondition.hostHeaders([`api.${props.domainName}`])],
        action: elbv2.ListenerAction.forward([tgBackend]),
      });

      this.httpsListener.addAction('RouteGateway', {
        priority: 20,
        conditions: [elbv2.ListenerCondition.hostHeaders([`gateway.${props.domainName}`])],
        action: elbv2.ListenerAction.forward([tgGateway]),
      });

      this.httpsListener.addAction('RouteWhatsapp', {
        priority: 30,
        conditions: [elbv2.ListenerCondition.hostHeaders([`wa.${props.domainName}`])],
        action: elbv2.ListenerAction.forward([tgWhatsapp]),
      });

      // {tenant}-{env}.{domainName} → las instancias dinámicas de Node-RED
      // se registran/eliminan programáticamente desde el backend (no CDK).
      // La prioridad 100+ queda libre para esas reglas dinámicas.

    } else {
      // Sin dominio: listener HTTP enruta por path
      httpListener.addAction('RouteBackend', {
        priority: 10,
        conditions: [elbv2.ListenerCondition.pathPatterns(['/api/*', '/internal/*', '/health'])],
        action: elbv2.ListenerAction.forward([tgBackend]),
      });

      httpListener.addAction('RouteGateway', {
        priority: 20,
        conditions: [elbv2.ListenerCondition.pathPatterns(['/auth/*', '/intent/*', '/message/*'])],
        action: elbv2.ListenerAction.forward([tgGateway]),
      });

      // Asignamos también la variable para que TypeScript no se queje
      this.httpsListener = httpListener as unknown as elbv2.ApplicationListener;
    }

    new CfnOutput(this, 'AlbDnsName', {
      value: this.alb.loadBalancerDnsName,
      description: 'Apuntar un CNAME *.tudominio.com → este valor',
    });
  }
}
