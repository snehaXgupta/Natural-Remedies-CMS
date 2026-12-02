import mongoose from 'mongoose';
import { z } from 'zod';

export const objectId = z
  .string()
  .refine((v) => mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v), 'Invalid id.');

export const idParams = z.object({ id: objectId });

export const pageQuery = {
  page: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
};

/**
 * Password policy: 10–128 characters with at least one letter and one digit.
 * Length matters more than symbol rules; adjust to company IT policy.
 */
export const password = z
  .string()
  .min(10, 'Use at least 10 characters.')
  .max(128, 'Use at most 128 characters.')
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'Include at least one letter and one number.');

export const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === '' ? undefined : v));

export const PHONE_REGEX = /^\+\d{2} \d{10}$/;
export const PHONE_ERROR = 'Enter mobile number as +XX XXXXXXXXXX (2-digit country code, e.g. +91, followed by 10 digits only).';

export const normalizePhone = (empty) => (v) => {
  if (typeof v !== 'string') return v;
  const trimmed = v.trim();
  if (!trimmed) return empty;
  const m = trimmed.match(/^\+(\d{2})\s*([\d\s-]+)$/);
  if (m) {
    const digits = m[2].replace(/[\s-]/g, '');
    if (/^\d{10}$/.test(digits)) return `+${m[1]} ${digits}`;
  }
  return trimmed;
};
