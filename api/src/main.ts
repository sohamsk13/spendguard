import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { cfg } from './config';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['log', 'warn', 'error'] });
  app.set('trust proxy', 1);
  app.enableCors({ origin: cfg.cors === '*' ? true : cfg.cors.split(','), exposedHeaders: ['X-Request-Id'] });
  app.use((req: any, res: any, next: any) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.getHttpAdapter().get('/health', (_req: any, res: any) => res.json({ ok: true }));
  await app.listen(cfg.port, '0.0.0.0');
  console.log(`SpendGuard API on :${cfg.port}`);
}
bootstrap();
