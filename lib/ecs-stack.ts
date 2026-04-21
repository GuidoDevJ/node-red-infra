import { Stack, type StackProps, Duration } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as servicediscovery from 'aws-cdk-lib/aws-servicediscovery';
import type { Construct } from 'constructs';
import type { RepoName } from './ecr-stack';
import type { PlatformSecrets } from './secrets-stack';

interface EcsStackProps extends StackProps {
  vpc: ec2.Vpc;
  sgBackend: ec2.SecurityGroup;
  sgGateway: ec2.SecurityGroup;
  sgFrontend: ec2.SecurityGroup;
  sgWhatsapp: ec2.SecurityGroup;
  sgNodered: ec2.SecurityGroup;
  repositories: Record<RepoName, ecr.Repository>;
  secrets: PlatformSecrets;
  redisEndpoint: string;
  flowsBucket: s3.Bucket;
}

export class EcsStack extends Stack {
  readonly cluster: ecs.Cluster;
  readonly backendService: ecs.FargateService;
  readonly gatewayService: ecs.FargateService;
  readonly frontendService: ecs.FargateService;
  readonly whatsappService: ecs.FargateService;

  constructor(scope: Construct, id: string, props: EcsStackProps) {
    super(scope, id, props);

    // ── Cluster ────────────────────────────────────────────────────────────
    this.cluster = new ecs.Cluster(this, 'Cluster', {
      clusterName: 'nodered-platform',
      vpc: props.vpc,
      containerInsights: true,
    });

    // ── IAM: Task Execution Role (pull ECR + read secrets) ─────────────────
    const executionRole = new iam.Role(this, 'TaskExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
      ],
    });
    // Leer secrets de Secrets Manager desde la Task Definition
    props.secrets.databaseUrl.grantRead(executionRole);
    props.secrets.internalSecret.grantRead(executionRole);
    props.secrets.gatewayRedisUrl.grantRead(executionRole);

    // ── IAM: Task Role del backend (ECS RunTask + S3 + Secrets) ───────────
    const backendTaskRole = new iam.Role(this, 'BackendTaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });
    // Provisionar instancias Node-RED
    backendTaskRole.addToPolicy(new iam.PolicyStatement({
      actions: ['ecs:RunTask', 'ecs:StopTask', 'ecs:DescribeTasks', 'ecs:ListTasks'],
      resources: ['*'],
    }));
    backendTaskRole.addToPolicy(new iam.PolicyStatement({
      actions: ['iam:PassRole'],
      resources: ['*'],
      conditions: { StringLike: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
    }));
    // Registrar/eliminar target groups en ALB para routing dinámico de Node-RED
    backendTaskRole.addToPolicy(new iam.PolicyStatement({
      actions: [
        'elasticloadbalancing:CreateTargetGroup',
        'elasticloadbalancing:DeleteTargetGroup',
        'elasticloadbalancing:CreateRule',
        'elasticloadbalancing:DeleteRule',
        'elasticloadbalancing:RegisterTargets',
        'elasticloadbalancing:DeregisterTargets',
        'elasticloadbalancing:DescribeTargetGroups',
        'elasticloadbalancing:DescribeRules',
      ],
      resources: ['*'],
    }));
    props.flowsBucket.grantReadWrite(backendTaskRole);
    props.secrets.internalSecret.grantRead(backendTaskRole);

    // ── Log Groups ─────────────────────────────────────────────────────────
    const logGroup = (name: string) =>
      new logs.LogGroup(this, `Log-${name}`, {
        logGroupName: `/nodered-platform/${name}`,
        retention: logs.RetentionDays.ONE_MONTH,
      });

    // ── Helper: crear servicio Fargate ─────────────────────────────────────
    const makeService = (opts: {
      name: string;
      repo: ecr.Repository;
      cpu: number;
      memoryMiB: number;
      port: number;
      sg: ec2.SecurityGroup;
      taskRole?: iam.Role;
      environment?: Record<string, string>;
      secrets?: Record<string, ecs.Secret>;
    }): ecs.FargateService => {
      const taskDef = new ecs.FargateTaskDefinition(this, `Td-${opts.name}`, {
        cpu: opts.cpu,
        memoryLimitMiB: opts.memoryMiB,
        executionRole,
        taskRole: opts.taskRole,
      });

      taskDef.addContainer(`Container-${opts.name}`, {
        image: ecs.ContainerImage.fromEcrRepository(opts.repo, 'latest'),
        portMappings: [{ containerPort: opts.port }],
        environment: opts.environment ?? {},
        secrets: opts.secrets ?? {},
        logging: ecs.LogDrivers.awsLogs({
          logGroup: logGroup(opts.name),
          streamPrefix: opts.name,
        }),
        healthCheck: {
          command: ['CMD-SHELL', `wget -qO- http://localhost:${opts.port}/health || exit 1`],
          interval: Duration.seconds(30),
          timeout: Duration.seconds(5),
          retries: 3,
          startPeriod: Duration.seconds(60),
        },
      });

      return new ecs.FargateService(this, `Svc-${opts.name}`, {
        cluster: this.cluster,
        taskDefinition: taskDef,
        serviceName: opts.name,
        desiredCount: 1,
        securityGroups: [opts.sg],
        vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
        assignPublicIp: false,
        circuitBreaker: { rollback: true },
        enableExecuteCommand: true,
      });
    };

    // ── Servicios fijos ────────────────────────────────────────────────────

    this.backendService = makeService({
      name: 'platform-backend',
      repo: props.repositories['backend'],
      cpu: 512,
      memoryMiB: 1024,
      port: 3000,
      sg: props.sgBackend,
      taskRole: backendTaskRole,
      environment: {
        NODE_ENV: 'production',
        RUNTIME: 'aws',
        AWS_REGION: this.region,
        FLOWS_BUCKET: props.flowsBucket.bucketName,
        ECS_CLUSTER: 'nodered-platform',
        NODERED_IMAGE: `${props.repositories['nodered-custom'].repositoryUri}:latest`,
        PG_SSL: 'true',
        PG_POOL_MAX: '5',
      },
      secrets: {
        DATABASE_URL: ecs.Secret.fromSecretsManager(props.secrets.databaseUrl),
        INTERNAL_SECRET: ecs.Secret.fromSecretsManager(props.secrets.internalSecret),
      },
    });

    this.gatewayService = makeService({
      name: 'api-gateway',
      repo: props.repositories['gateway'],
      cpu: 256,
      memoryMiB: 512,
      port: 8080,
      sg: props.sgGateway,
      environment: {
        NODE_ENV: 'production',
        PORT: '8080',
        PLATFORM_URL: 'http://platform-backend.nodered-platform.local:3000',
      },
      secrets: {
        PLATFORM_TENANT_SLUG: ecs.Secret.fromSecretsManager(props.secrets.internalSecret),
        PLATFORM_INTERNAL_SECRET: ecs.Secret.fromSecretsManager(props.secrets.internalSecret),
        REDIS_URL: ecs.Secret.fromSecretsManager(props.secrets.gatewayRedisUrl),
      },
    });

    this.frontendService = makeService({
      name: 'nodered-frontend',
      repo: props.repositories['frontend'],
      cpu: 256,
      memoryMiB: 512,
      port: 3001,
      sg: props.sgFrontend,
      environment: {
        NODE_ENV: 'production',
        PORT: '3001',
      },
    });

    this.whatsappService = makeService({
      name: 'nodered-whatsapp',
      repo: props.repositories['whatsapp'],
      cpu: 256,
      memoryMiB: 512,
      port: 9002,
      sg: props.sgWhatsapp,
      environment: {
        NODE_ENV: 'production',
        PORT: '9002',
      },
    });

    // Service Discovery interno: el gateway encuentra al backend por nombre DNS.
    const namespace = new servicediscovery.PrivateDnsNamespace(this, 'Namespace', {
      name: 'nodered-platform.local',
      vpc: props.vpc,
    });
    this.backendService.enableCloudMap({ cloudMapNamespace: namespace, name: 'platform-backend' });
  }
}
