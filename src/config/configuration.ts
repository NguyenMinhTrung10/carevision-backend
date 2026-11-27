export interface AppConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  accessTtlSeconds: number;
  refreshTtlDays: number;
  storageDir: string;
  corsOrigins: string[];
  timezone: string;
  escalationCheckMs: number;
}

export function loadConfig(): AppConfig {
  const env = process.env;
  const jwtSecret = env.JWT_SECRET ?? '';
  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET phải có ít nhất 32 ký tự (tạo bằng: openssl rand -hex 32)');
  }
  if (env.NODE_ENV === 'production' && jwtSecret.includes('change-me')) {
    throw new Error('JWT_SECRET vẫn là giá trị mẫu, hãy đổi trước khi chạy production');
  }
  const timezone = env.APP_TIMEZONE ?? 'Asia/Ho_Chi_Minh';
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  } catch {
    throw new Error(`APP_TIMEZONE không hợp lệ: ${timezone}`);
  }
  return {
    timezone,
    escalationCheckMs: Number(env.ESCALATION_CHECK_MS ?? 15000),
    nodeEnv: env.NODE_ENV ?? 'development',
    port: Number(env.PORT ?? 8000),
    databaseUrl:
      env.DATABASE_URL ?? 'postgresql://carevision:carevision@localhost:5432/carevision',
    jwtSecret,
    accessTtlSeconds: Number(env.ACCESS_TTL_SECONDS ?? 900),
    refreshTtlDays: Number(env.REFRESH_TTL_DAYS ?? 7),
    storageDir: env.STORAGE_DIR ?? './storage',
    corsOrigins: (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

export type ConfigShape = { app: AppConfig };
