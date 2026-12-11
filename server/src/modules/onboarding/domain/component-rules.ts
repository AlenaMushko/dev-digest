import type { OnboardingComponent } from '@devdigest/shared';

/**
 * Closed rule table of the system-diagram detector (system-diagram/AC-2).
 * Data only: a component can exist only if its source is listed here.
 */
export type ComponentKind = OnboardingComponent['kind'];

/** Kind rank for ordering (AC-8). Local on purpose: no runtime import of the shared enum. */
export const KIND_RANK = [
  'proxy',
  'client',
  'server',
  'auth',
  'database',
  'cache',
  'queue',
  'storage',
  'email',
] as const satisfies readonly ComponentKind[];

export interface ComponentRule {
  kind: ComponentKind;
  name: string;
}

/** Client frameworks, highest priority first (one client per package.json, AC-4). */
export const CLIENT_PRIORITY: readonly string[] = ['next', '@angular/core', 'react', 'vue', 'svelte'];

/** Server frameworks, highest priority first; `@nestjs/core` suppresses express / fastify (AC-4). */
export const SERVER_PRIORITY: readonly string[] = ['@nestjs/core', 'fastify', 'express', 'koa'];

/** Framework dependency -> component (the only dependencies whose range gives a version). */
export const FRAMEWORK_RULES: ReadonlyMap<string, ComponentRule> = new Map<string, ComponentRule>([
  ['react', { kind: 'client', name: 'React' }],
  ['next', { kind: 'client', name: 'Next.js' }],
  ['vue', { kind: 'client', name: 'Vue' }],
  ['@angular/core', { kind: 'client', name: 'Angular' }],
  ['svelte', { kind: 'client', name: 'Svelte' }],
  ['@nestjs/core', { kind: 'server', name: 'NestJS' }],
  ['express', { kind: 'server', name: 'Express' }],
  ['fastify', { kind: 'server', name: 'Fastify' }],
  ['koa', { kind: 'server', name: 'Koa' }],
]);

/** Other dependencies -> component (never a version). */
export const DEPENDENCY_RULES: ReadonlyMap<string, ComponentRule> = new Map<string, ComponentRule>([
  ['bullmq', { kind: 'queue', name: 'BullMQ' }],
  ['nodemailer', { kind: 'email', name: 'Nodemailer' }],
  ['jsonwebtoken', { kind: 'auth', name: 'JWT' }],
  ['@nestjs/jwt', { kind: 'auth', name: 'JWT' }],
  ['passport-jwt', { kind: 'auth', name: 'JWT' }],
  ['passport', { kind: 'auth', name: 'Passport' }],
]);

/** Compose image repository name (last path segment, lower case) -> component. */
export const IMAGE_RULES: ReadonlyMap<string, ComponentRule> = new Map<string, ComponentRule>([
  ['postgres', { kind: 'database', name: 'PostgreSQL' }],
  ['postgresql', { kind: 'database', name: 'PostgreSQL' }],
  ['mysql', { kind: 'database', name: 'MySQL' }],
  ['mariadb', { kind: 'database', name: 'MariaDB' }],
  ['mongo', { kind: 'database', name: 'MongoDB' }],
  ['mongodb', { kind: 'database', name: 'MongoDB' }],
  ['redis', { kind: 'cache', name: 'Redis' }],
  ['memcached', { kind: 'cache', name: 'Memcached' }],
  ['rabbitmq', { kind: 'queue', name: 'RabbitMQ' }],
  ['kafka', { kind: 'queue', name: 'Kafka' }],
  ['minio', { kind: 'storage', name: 'MinIO' }],
  ['nginx', { kind: 'proxy', name: 'nginx' }],
  ['traefik', { kind: 'proxy', name: 'Traefik' }],
  ['caddy', { kind: 'proxy', name: 'Caddy' }],
]);

/** `.env.example` variable-name prefix -> component (names only, never values). */
export const ENV_PREFIX_RULES: readonly (readonly [string, ComponentRule])[] = [
  ['AWS_S3_', { kind: 'storage', name: 'AWS S3' }],
  ['AWS_SES_', { kind: 'email', name: 'AWS SES' }],
  ['SES_', { kind: 'email', name: 'AWS SES' }],
  ['JWT_', { kind: 'auth', name: 'JWT' }],
  ['REDIS_', { kind: 'cache', name: 'Redis' }],
  ['MEMCACHED_', { kind: 'cache', name: 'Memcached' }],
  ['RABBITMQ_', { kind: 'queue', name: 'RabbitMQ' }],
  ['KAFKA_', { kind: 'queue', name: 'Kafka' }],
  ['MINIO_', { kind: 'storage', name: 'MinIO' }],
  ['MONGO_', { kind: 'database', name: 'MongoDB' }],
  ['MYSQL_', { kind: 'database', name: 'MySQL' }],
  ['MARIADB_', { kind: 'database', name: 'MariaDB' }],
  ['POSTGRES_', { kind: 'database', name: 'PostgreSQL' }],
];

/** ORM dependency -> display name (edge label only, never a node; AC-5). Table order = priority. */
export const ORM_RULES: readonly (readonly [string, string])[] = [
  ['@prisma/client', 'Prisma'],
  ['prisma', 'Prisma'],
  ['typeorm', 'TypeORM'],
  ['drizzle-orm', 'Drizzle'],
  ['sequelize', 'Sequelize'],
  ['knex', 'Knex'],
  ['mongoose', 'Mongoose'],
];

/** Compose file names read for components (root only, like the facts). */
export const COMPOSE_FILES: readonly string[] = [
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
];

export const ENV_FILE = '.env.example';
