import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { logSafe } from '../utils/logSafe.js';

interface AuthRequest extends Request {
  role?: 'admin';
}

const DEFAULT_AUTH_FAILURE_DELAY_MS = 1000;
const MAX_AUTH_FAILURE_DELAY_MS = 30000;

function getAdminKey() {
  return process.env.ADMIN_API_KEY || '';
}

function getAuthFailureDelayMs(): number {
  const raw = process.env.ADMIN_AUTH_FAILURE_DELAY_MS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_AUTH_FAILURE_DELAY_MS;

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_AUTH_FAILURE_DELAY_MS;
  return Math.min(Math.floor(parsed), MAX_AUTH_FAILURE_DELAY_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function keyDigest(key: string): Buffer {
  return crypto.createHash('sha256').update(key, 'utf8').digest();
}

function keysMatch(expected: string, provided: string): boolean {
  return crypto.timingSafeEqual(keyDigest(expected), keyDigest(provided));
}

function sendAuthError(res: Response, req: Request, status: number, message: string): void {
  console.warn(`[ADMIN_AUTH] ${status} - ${message} | IP: ${req.ip} | Path: ${logSafe(req.path)}`);
  res.status(status).json({
    success: false,
    error: { message },
  });
}

async function rejectAuth(
  res: Response,
  req: Request,
  status: number,
  message: string
): Promise<void> {
  const delayMs = getAuthFailureDelayMs();
  if (delayMs > 0) await sleep(delayMs);
  sendAuthError(res, req, status, message);
}

// Per-IP failure budget shared by EVERY admin endpoint. The verify-only
// limiter in index.ts left the other admin routes falling back to the
// generous global API limiter (2000/15 min), so key-guessing against
// mutating endpoints was concentrated nowhere. Only 401/403/429 count
// against the budget (requestWasSuccessful): valid-key requests that end
// in 400/409/412/500 are decremented on finish, so legitimate traffic is
// net-zero - with the default statusCode < 400 rule, 30 routine errors in
// 15 min would lock the admin out. Cap is env-tunable for NAT-heavy
// deployments (shared egress IPs collapse budgets); raise via
// ADMIN_AUTH_FAIL_MAX if several admins share one IP.
const adminAuthFailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Math.max(1, Number(process.env.ADMIN_AUTH_FAIL_MAX) || 30),
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) =>
    res.statusCode !== 401 && res.statusCode !== 403 && res.statusCode !== 429,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res, _next, options) => {
    console.warn(`[ADMIN_AUTH] failure budget exhausted for ${req.ip} (path: ${logSafe(req.originalUrl || req.url)})`);
    res.status(options.statusCode).json(options.message);
  },
  message: { success: false, error: { message: 'Too many failed API key attempts. Try again later.' } },
});

async function checkAdminKey(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const adminKey = getAdminKey();

    if (!adminKey) {
      await rejectAuth(res, req, 403, 'ADMIN_API_KEY not configured');
      return;
    }

    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey !== 'string' || !apiKey) {
      await rejectAuth(res, req, 401, 'Missing API key');
      return;
    }

    if (!keysMatch(adminKey, apiKey)) {
      await rejectAuth(res, req, 401, 'Invalid API key');
      return;
    }
  } catch {
    sendAuthError(res, req, 401, 'Key validation error');
    return;
  }

  (req as AuthRequest).role = 'admin';
  next();
}

export function requireAdminKey(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Count this attempt against the per-IP failure budget; the key check
  // runs only if the IP still has attempts left (successes are decremented
  // on response finish, so legitimate admin traffic never drains the budget).
  adminAuthFailLimiter(req, res, () => {
    void checkAdminKey(req, res, next);
  });
}
