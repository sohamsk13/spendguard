import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { DbModule } from './db.service';
import { AuthModule } from './auth';
import { Audit } from './audit.service';
import { AiClient } from './ai.client';
import { Events } from './events.service';
import { Pipeline } from './pipeline.service';
import { ClaimsController } from './claims.controller';
import { AnalyticsController } from './analytics.controller';
import { AdminController } from './admin.controller';
import { DemoController } from './demo.controller';
import { Seeder } from './seed';

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 240 }]), DbModule, AuthModule],
  controllers: [ClaimsController, AnalyticsController, AdminController, DemoController],
  providers: [Audit, AiClient, Events, Pipeline, Seeder, ClaimsController, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
