import { Stack, type StackProps, RemovalPolicy, CfnOutput } from 'aws-cdk-lib';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import type { Construct } from 'constructs';

export type RepoName = 'backend' | 'gateway' | 'frontend' | 'whatsapp' | 'nodered-custom';

export class EcrStack extends Stack {
  readonly repositories: Record<RepoName, ecr.Repository>;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const repoNames: RepoName[] = ['backend', 'gateway', 'frontend', 'whatsapp', 'nodered-custom'];

    this.repositories = Object.fromEntries(
      repoNames.map((name) => {
        const repo = new ecr.Repository(this, `Repo-${name}`, {
          repositoryName: `nodered-platform/${name}`,
          removalPolicy: RemovalPolicy.RETAIN,
          lifecycleRules: [
            {
              description: 'Keep last 10 images',
              maxImageCount: 10,
            },
          ],
          imageScanOnPush: true,
        });

        new CfnOutput(this, `RepoUri-${name}`, {
          exportName: `nodered-ecr-${name}`,
          value: repo.repositoryUri,
        });

        return [name, repo];
      }),
    ) as Record<RepoName, ecr.Repository>;
  }
}
