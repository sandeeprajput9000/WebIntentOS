import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { User } from './models.js';
import { audit } from './audit.js';

export type Role = 'ADMIN' | 'IT_MANAGER' | 'ENGINEER' | 'EMPLOYEE';
export type AuthUser = { id: string; name: string; email: string; role: Role; department: string; organizationId: string };
declare global { namespace Express { interface Request { user?: AuthUser } } }

const secret = () => process.env.JWT_SECRET || 'resolveai-development-only-change-me';
export function issueToken(user: AuthUser) { return jwt.sign(user, secret(), { expiresIn: '10h', issuer: 'resolveai' }); }
export function sessionCookieOptions() { return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, maxAge: 10 * 60 * 60 * 1000, path: '/' }; }

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const cookieToken=req.headers.cookie?.split(';').map((part)=>part.trim()).find((part)=>part.startsWith('resolveai_session='))?.slice('resolveai_session='.length);
    const token = req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? (cookieToken?decodeURIComponent(cookieToken):undefined);
    if (!token) return res.status(401).json({ error: 'Sign in to continue.' });
    const payload = jwt.verify(token, secret(), { issuer: 'resolveai' }) as AuthUser;
    const active:any = await User.findOne({ _id: payload.id, organizationId: payload.organizationId, isActive: true }).select('name email role department organizationId').lean();
    if (!active) return res.status(401).json({ error: 'This account is inactive.' });
    req.user = { id: String(active._id), name: active.name, email: active.email, role: active.role, department: active.department, organizationId: active.organizationId };
    next();
  } catch { return res.status(401).json({ error: 'Your session has expired. Sign in again.' }); }
}

export function allow(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      const message='Your role does not have permission to do this.';
      if(req.user)void audit(req.user,{actionName:`blocked:${req.method} ${req.path}`,targetType:'authorization',targetId:req.path,status:'blocked',errorDetails:message}).catch((error)=>console.error('Could not audit blocked request:',error));
      return res.status(403).json({ error: message });
    }
    next();
  };
}

