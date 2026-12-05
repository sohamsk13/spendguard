import { CanActivate, ExecutionContext, Injectable, SetMetadata, UnauthorizedException, ForbiddenException, createParamDecorator, Controller, Post, Body, Get, UseGuards, Module } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Throttle } from '@nestjs/throttler';
import * as jwt from 'jsonwebtoken';
import * as bcrypt from 'bcryptjs';
import { cfg } from './config';
import { Db } from './db.service';

export type Role = 'employee' | 'manager' | 'finance';
export interface AuthUser { id: number; role: Role; team: string; name: string; email: string }

export const Roles = (...r: Role[]) => SetMetadata('roles', r);
export const Me = createParamDecorator((_d, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user as AuthUser);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector) {}
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const h: string = req.headers['authorization'] || '';
    const tok = h.startsWith('Bearer ') ? h.slice(7) : (req.query?.token as string);
    if (!tok) throw new UnauthorizedException('Sign in required');
    try {
      req.user = jwt.verify(tok, cfg.jwt) as AuthUser;
    } catch {
      throw new UnauthorizedException('Session expired');
    }
    const roles = this.reflector.get<Role[]>('roles', ctx.getHandler()) || this.reflector.get<Role[]>('roles', ctx.getClass());
    if (roles?.length && !roles.includes(req.user.role)) throw new ForbiddenException(`Requires role: ${roles.join(' or ')}`);
    return true;
  }
}

@Controller('auth')
export class AuthController {
  constructor(private db: Db) {}
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  @Post('login')
  async login(@Body() b: { email: string; password: string }) {
    const u = await this.db.one('SELECT * FROM users WHERE email = $1', [String(b?.email || '').toLowerCase()]);
    if (!u || !(await bcrypt.compare(String(b?.password || ''), u.password_hash))) throw new UnauthorizedException('Wrong email or password');
    const user: AuthUser = { id: u.id, role: u.role, team: u.team, name: u.name, email: u.email };
    return { token: jwt.sign(user, cfg.jwt, { expiresIn: '12h' }), user };
  }
  @Get('demo-users')
  async demo() {
    return this.db.q("SELECT email, name, role, team FROM users WHERE email IN ('priya@spendguard.demo','anita@spendguard.demo','vikram@spendguard.demo') ORDER BY CASE role WHEN 'finance' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END");
  }
  @UseGuards(AuthGuard)
  @Get('me')
  me(@Me() u: AuthUser) {
    return u;
  }
}

@Module({ controllers: [AuthController], providers: [AuthGuard], exports: [AuthGuard] })
export class AuthModule {}
