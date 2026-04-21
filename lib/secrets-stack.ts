import { Stack, type StackProps } from 'aws-cdk-lib';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';

export interface PlatformSecrets {
  databaseUrl: secretsmanager.Secret;
  internalSecret: secretsmanager.Secret;
  gatewayRedisUrl: secretsmanager.Secret;
}

export class SecretsStack extends Stack {
  readonly secrets: PlatformSecrets;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    // DATABASE_URL de Supabase — se rellena manualmente después del deploy.
    // aws secretsmanager put-secret-value \
    //   --secret-id /nodered-platform/database-url \
    //   --secret-string "postgresql://postgres.[ref]:[pwd]@...pooler.supabase.com:6543/postgres"
    const databaseUrl = new secretsmanager.Secret(this, 'DatabaseUrl', {
      secretName: '/nodered-platform/database-url',
      description: 'Supabase PostgreSQL connection string (Transaction Pooler, port 6543)',
    });

    // Secreto compartido entre gateway, backend y settings.js de Node-RED.
    // Se genera automáticamente — copiar el valor tras el deploy.
    const internalSecret = new secretsmanager.Secret(this, 'InternalSecret', {
      secretName: '/nodered-platform/internal-secret',
      description: 'X-Internal-Secret header value for inter-service auth',
      generateSecretString: {
        passwordLength: 64,
        excludePunctuation: true,
      },
    });

    // redis://... — se rellena después de que DataStack exponga el endpoint.
    const gatewayRedisUrl = new secretsmanager.Secret(this, 'GatewayRedisUrl', {
      secretName: '/nodered-platform/redis-url',
      description: 'ElastiCache Redis URL for gateway session store (rediss://...)',
    });

    this.secrets = { databaseUrl, internalSecret, gatewayRedisUrl };
  }
}
