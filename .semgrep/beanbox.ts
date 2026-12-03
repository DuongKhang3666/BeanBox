// Test cho .semgrep/beanbox.yml. Chạy: semgrep --test .semgrep/
import { jwtVerify } from 'jose';
import jwt from 'jsonwebtoken';
// ruleid: beanbox-no-child-process
import { exec } from 'node:child_process';
import type { Request, Response } from 'express';

declare const prisma: any;
declare const logger: any;

export async function rawSql(req: Request, tx: any) {
  // ruleid: beanbox-prisma-raw-unsafe
  await prisma.$queryRawUnsafe('SELECT * FROM "User" WHERE email = \'' + req.query.email + '\'');
  // ruleid: beanbox-prisma-raw-unsafe
  await tx.$executeRawUnsafe(`DELETE FROM "Cart" WHERE id = '${req.params.id}'`);
  // ok: beanbox-prisma-raw-unsafe
  await prisma.$queryRaw`SELECT * FROM "User" WHERE email = ${req.query.email}`;
}

export function redirects(req: Request, res: Response) {
  // ruleid: beanbox-redirect-user-input
  res.redirect(req.query.next as string);
  // ruleid: beanbox-redirect-user-input
  res.redirect(302, `/${req.body.to}`);
  // ok: beanbox-redirect-user-input
  res.redirect('/dang-nhap');
}

export function logging(req: Request) {
  // ruleid: beanbox-log-raw-request
  logger.info(req.headers);
  // ruleid: beanbox-log-raw-request
  logger.warn({ headers: req.headers }, 'yêu cầu lạ');
  // ruleid: beanbox-log-raw-request
  logger.error({ body: req.body }, 'lỗi');
  // ruleid: beanbox-log-raw-request
  console.log('body', req.body);
  // ok: beanbox-log-raw-request
  logger.info({ requestId: req.id, userId: 'u1' }, 'ok');
}

export async function verify(token: string, key: Uint8Array, secret: string) {
  // ruleid: beanbox-jwt-verify-without-algorithms
  await jwtVerify(token, key);
  // ruleid: beanbox-jwt-verify-without-algorithms
  await jwtVerify(token, key, { issuer: 'beanbox' });
  // ruleid: beanbox-jwt-verify-without-algorithms
  jwt.verify(token, secret);
  // ok: beanbox-jwt-verify-without-algorithms
  await jwtVerify(token, key, { algorithms: ['HS256'], issuer: 'beanbox' });
  // ok: beanbox-jwt-verify-without-algorithms
  jwt.verify(token, secret, { algorithms: ['HS256'] });
}

export function run(cmd: string) {
  exec(cmd);
}
