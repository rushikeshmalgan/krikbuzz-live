// Who is making the request, as proven by a valid JWT. Set by requireAuth.
export type Role = 'fan' | 'admin';

export interface AuthUser {
  id: string; // users.id (uuid), taken from the token's `sub`
  role: Role; // taken from the token's `role`
}

// Adds `req.user` to Express's Request type. It is undefined until requireAuth has run.
declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}
