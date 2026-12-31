import { CookieOptions } from 'express';

export const CAMPUS_READ = 'campus-read';
export const CAMPUS_COOKIE = '__Host-campus_session';
export const CAMPUS_SESSION_PREFIX = 'campusSession';
export const CAMPUS_RATE_LIMIT_PREFIX = 'campusSessionRateLimit';
export const CAMPUS_RATE_LIMIT_WINDOW_SECONDS = 60;
export const CAMPUS_SESSION_SCOPE = 'notice:read' as const;
export const CAMPUS_POLICY_ID = 1;
export const CAMPUS_TOKEN_BYTES = 32;
export const CAMPUS_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
export const CAMPUS_SESSION_SECONDS = 14 * 24 * 60 * 60;
export const CAMPUS_SESSION_MS = CAMPUS_SESSION_SECONDS * 1000;
export const CAMPUS_ENROLLMENT_GRACE_DAYS = 7;
export const CAMPUS_ENROLLMENT_GRACE_MS =
  CAMPUS_ENROLLMENT_GRACE_DAYS * 24 * 60 * 60 * 1000;

export const CAMPUS_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
};
