import { Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import type { Construct } from 'constructs';

export class NetworkStack extends Stack {
  readonly vpc: ec2.Vpc;
  readonly sgAlb: ec2.SecurityGroup;
  readonly sgBackend: ec2.SecurityGroup;
  readonly sgGateway: ec2.SecurityGroup;
  readonly sgFrontend: ec2.SecurityGroup;
  readonly sgWhatsapp: ec2.SecurityGroup;
  readonly sgNodered: ec2.SecurityGroup;
  readonly sgRedis: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    // ── VPC: 2 AZs, 1 NAT Gateway (ahorro vs 2) ───────────────────────────
    this.vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        { name: 'Public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'Private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
      ],
    });

    // ── Security Groups ────────────────────────────────────────────────────

    this.sgAlb = new ec2.SecurityGroup(this, 'SgAlb', {
      vpc: this.vpc,
      description: 'ALB — public HTTP/HTTPS',
      allowAllOutbound: true,
    });
    this.sgAlb.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'HTTP');
    this.sgAlb.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS');

    this.sgBackend = new ec2.SecurityGroup(this, 'SgBackend', {
      vpc: this.vpc,
      description: 'NestJS platform backend',
      allowAllOutbound: true,
    });
    this.sgBackend.addIngressRule(this.sgAlb, ec2.Port.tcp(3000), 'ALB → backend');

    this.sgGateway = new ec2.SecurityGroup(this, 'SgGateway', {
      vpc: this.vpc,
      description: 'API Gateway',
      allowAllOutbound: true,
    });
    this.sgGateway.addIngressRule(this.sgAlb, ec2.Port.tcp(8080), 'ALB → gateway');

    this.sgFrontend = new ec2.SecurityGroup(this, 'SgFrontend', {
      vpc: this.vpc,
      description: 'Admin Next.js frontend',
      allowAllOutbound: true,
    });
    this.sgFrontend.addIngressRule(this.sgAlb, ec2.Port.tcp(3001), 'ALB → frontend');

    this.sgWhatsapp = new ec2.SecurityGroup(this, 'SgWhatsapp', {
      vpc: this.vpc,
      description: 'WhatsApp / Genkit UI',
      allowAllOutbound: true,
    });
    this.sgWhatsapp.addIngressRule(this.sgAlb, ec2.Port.tcp(9002), 'ALB → whatsapp');

    this.sgNodered = new ec2.SecurityGroup(this, 'SgNodered', {
      vpc: this.vpc,
      description: 'Node-RED dynamic tasks',
      allowAllOutbound: true,
    });
    // ALB enruta {tenant}-{env}.dominio → instancias Node-RED
    this.sgNodered.addIngressRule(this.sgAlb, ec2.Port.tcp(1880), 'ALB → nodered');
    // Backend llama internamente a Node-RED para health-check / provisioning
    this.sgNodered.addIngressRule(this.sgBackend, ec2.Port.tcp(1880), 'backend → nodered');

    this.sgRedis = new ec2.SecurityGroup(this, 'SgRedis', {
      vpc: this.vpc,
      description: 'ElastiCache Redis — sesiones del gateway',
      allowAllOutbound: false,
    });
    this.sgRedis.addIngressRule(this.sgGateway, ec2.Port.tcp(6379), 'gateway → redis');
  }
}
