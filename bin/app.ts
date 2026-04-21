#!/usr/bin/env node
import 'aws-cdk-lib/region-info';
import { App, Tags } from 'aws-cdk-lib';
import { NetworkStack } from '../lib/network-stack';
import { DataStack } from '../lib/data-stack';
import { EcrStack } from '../lib/ecr-stack';
import { SecretsStack } from '../lib/secrets-stack';
import { EcsStack } from '../lib/ecs-stack';
import { AlbStack } from '../lib/alb-stack';
import { GithubOidcStack } from '../lib/github-oidc-stack';

const app = new App();

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? 'us-east-1',
};

// ─── Configuración del entorno ────────────────────────────────────────────────
// Ajustar según el dominio real cuando esté disponible.
const config = {
  githubOrg: 'gerardobalmaceda',
  domainName: app.node.tryGetContext('domainName') as string | undefined,
};

// ─── Stacks ───────────────────────────────────────────────────────────────────

const networkStack = new NetworkStack(app, 'NodeRedNetwork', { env });

const dataStack = new DataStack(app, 'NodeRedData', {
  env,
  vpc: networkStack.vpc,
  redisSecurityGroup: networkStack.sgRedis,
});

const ecrStack = new EcrStack(app, 'NodeRedEcr', { env });

const secretsStack = new SecretsStack(app, 'NodeRedSecrets', { env });

const ecsStack = new EcsStack(app, 'NodeRedEcs', {
  env,
  vpc: networkStack.vpc,
  sgBackend: networkStack.sgBackend,
  sgGateway: networkStack.sgGateway,
  sgFrontend: networkStack.sgFrontend,
  sgWhatsapp: networkStack.sgWhatsapp,
  sgNodered: networkStack.sgNodered,
  repositories: ecrStack.repositories,
  secrets: secretsStack.secrets,
  redisEndpoint: dataStack.redisEndpoint,
  flowsBucket: dataStack.flowsBucket,
});

const albStack = new AlbStack(app, 'NodeRedAlb', {
  env,
  vpc: networkStack.vpc,
  sgAlb: networkStack.sgAlb,
  backendService: ecsStack.backendService,
  gatewayService: ecsStack.gatewayService,
  frontendService: ecsStack.frontendService,
  whatsappService: ecsStack.whatsappService,
  domainName: config.domainName,
});

new GithubOidcStack(app, 'NodeRedGithubOidc', {
  env,
  githubOrg: config.githubOrg,
  repositories: ecrStack.repositories,
  ecsCluster: ecsStack.cluster,
});

// Dependencias explícitas
dataStack.addDependency(networkStack);
ecsStack.addDependency(networkStack);
ecsStack.addDependency(dataStack);
ecsStack.addDependency(ecrStack);
ecsStack.addDependency(secretsStack);
albStack.addDependency(ecsStack);

Tags.of(app).add('project', 'node-red-platform');
Tags.of(app).add('managed-by', 'cdk');

app.synth();
