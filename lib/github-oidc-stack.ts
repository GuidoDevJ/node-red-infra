import { Stack, type StackProps, CfnOutput } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import type { Construct } from 'constructs';
import type { RepoName } from './ecr-stack';

interface GithubOidcStackProps extends StackProps {
  githubOrg: string;
  repositories: Record<RepoName, ecr.Repository>;
  ecsCluster: import('aws-cdk-lib/aws-ecs').Cluster;
}

export class GithubOidcStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubOidcStackProps) {
    super(scope, id, props);

    // ── OIDC Provider (uno por cuenta AWS, idempotente) ────────────────────
    const oidcProvider = new iam.OpenIdConnectProvider(this, 'GithubOidc', {
      url: 'https://token.actions.githubusercontent.com',
      clientIds: ['sts.amazonaws.com'],
      // SHA-1 del certificado intermedio de GitHub Actions OIDC
      thumbprints: ['6938fd4d98bab03faadb97b34396831e3780aea1'],
    });

    // ── IAM Role que asumen los workflows de GitHub ────────────────────────
    const deployRole = new iam.Role(this, 'GithubDeployRole', {
      roleName: 'github-nodered-deploy',
      assumedBy: new iam.WebIdentityPrincipal(oidcProvider.openIdConnectProviderArn, {
        StringLike: {
          // Permite que cualquier repo de la org asuma el role.
          // Restringir por repo si se quiere más control:
          // 'token.actions.githubusercontent.com:sub': 'repo:org/repo:ref:refs/heads/main'
          'token.actions.githubusercontent.com:sub': `repo:${props.githubOrg}/*:*`,
        },
        StringEquals: {
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
        },
      }),
      description: 'Rol asumido por GitHub Actions para deploy a ECS',
    });

    // ECR: push de imágenes
    deployRole.addToPolicy(new iam.PolicyStatement({
      sid: 'ECRAuth',
      actions: ['ecr:GetAuthorizationToken'],
      resources: ['*'],
    }));

    const ecrRepos = Object.values(props.repositories);
    deployRole.addToPolicy(new iam.PolicyStatement({
      sid: 'ECRPush',
      actions: [
        'ecr:BatchCheckLayerAvailability',
        'ecr:GetDownloadUrlForLayer',
        'ecr:BatchGetImage',
        'ecr:InitiateLayerUpload',
        'ecr:UploadLayerPart',
        'ecr:CompleteLayerUpload',
        'ecr:PutImage',
      ],
      resources: ecrRepos.map((r) => r.repositoryArn),
    }));

    // ECS: actualizar servicios y esperar estabilidad
    deployRole.addToPolicy(new iam.PolicyStatement({
      sid: 'ECSdeploy',
      actions: [
        'ecs:UpdateService',
        'ecs:DescribeServices',
        'ecs:DescribeTaskDefinition',
        'ecs:RegisterTaskDefinition',
        'ecs:ListTasks',
        'ecs:DescribeTasks',
      ],
      resources: ['*'],
    }));

    // CloudWatch Logs: ver logs de deployments
    deployRole.addToPolicy(new iam.PolicyStatement({
      sid: 'Logs',
      actions: ['logs:DescribeLogGroups', 'logs:GetLogEvents'],
      resources: ['*'],
    }));

    new CfnOutput(this, 'DeployRoleArn', {
      value: deployRole.roleArn,
      description: 'Valor para el secret AWS_ROLE_ARN en cada repo de GitHub',
    });
  }
}
