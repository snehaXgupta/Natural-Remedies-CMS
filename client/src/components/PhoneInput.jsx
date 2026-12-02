import { useEffect, useState } from 'react';

export const PHONE_REGEX = /^\+\d{2} \d{10}$/;
export const PHONE_ERROR_MSG = 'Enter mobile number as +XX XXXXXXXXXX (2-digit country code, default +91, and 10 digits only).';

/** Normalize valid/near-valid phone strings like "+919876543210" or "9876543210" -> "+91 9876543210". */
export function normalizePhoneValue(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const withCode = s.match(/^\+(\d{2})[\s-]*(.+)$/);
  if (withCode) {
    const digits = withCode[2].replace(/\D/g, '');
    return digits ? `+${withCode[1]} ${digits}` : '';
  }
  const bareDigits = s.replace(/\D/g, '');
  if (bareDigits.length === 10) return `+91 ${bareDigits}`;
  return s;
}

export function validatePhone(value, { required = false } = {}) {
  const s = String(value || '').trim();
  if (!s) {
    return required ? PHONE_ERROR_MSG : null;
  }
  if (!PHONE_REGEX.test(s)) {
    return PHONE_ERROR_MSG;
  }
  return null;
}

function parseParts(value) {
  const s = String(value || '').trim();
  if (!s) return { code: '91', digits: '' };
  const m = s.match(/^\+(\d{0,2})\s*(.*)$/);
  if (m) {
    return {
      code: m[1] || '91',
      digits: (m[2] || '').replace(/\D/g, ''),
    };
  }
  const onlyDigits = s.replace(/\D/g, '');
  return { code: '91', digits: onlyDigits };
}

/**
 * Formatted phone input enforcing +XX (default +91) + 10 digits only.
 * Emits "" when digits are empty, otherwise "+XX <digits>".
 */
export function PhoneInput({
  id,
  value,
  onChange,
  onBlur,
  placeholder = '10-digit number',
  disabled = false,
  className = '',
  compact = false,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}) {
  const parsed = parseParts(value);
  const [countryCode, setCountryCode] = useState(parsed.code || '91');

  useEffect(() => {
    const next = parseParts(value);
    if (next.digits && next.code) {
      setCountryCode(next.code);
    } else if (!value) {
      setCountryCode('91');
    }
  }, [value]);

  const heightCls = compact ? 'h-8 text-xs' : 'field-input';
  const legacyInvalidDigits = parsed.digits.length > 10;

  const handleCodeChange = (e) => {
    const nextCode = e.target.value.replace(/\D/g, '').slice(0, 2);
    setCountryCode(nextCode);
    if (parsed.digits) {
      onChange?.(`+${nextCode} ${parsed.digits}`);
    }
  };

  const handleCodeBlur = () => {
    const finalCode = countryCode.length === 2 ? countryCode : '91';
    setCountryCode(finalCode);
    if (parsed.digits) {
      onChange?.(`+${finalCode} ${parsed.digits}`);
    }
    onBlur?.();
  };

  const handleDigitsChange = (e) => {
    const nextDigits = e.target.value.replace(/\D/g, '').slice(0, 10);
    const activeCode = countryCode.length === 2 ? countryCode : '91';
    if (!nextDigits) {
      onChange?.('');
    } else {
      onChange?.(`+${activeCode} ${nextDigits}`);
    }
  };

  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <div className="relative flex items-center shrink-0">
        <span className="pointer-events-none absolute left-2 text-xs font-semibold text-slate-500">+</span>
        <input
          type="text"
          inputMode="numeric"
          maxLength={2}
          disabled={disabled}
          value={countryCode}
          onChange={handleCodeChange}
          onBlur={handleCodeBlur}
          aria-label="Country code (2 digits, default 91)"
          className={`${heightCls} !w-14 pl-5 pr-1.5 text-center font-mono ${
            compact ? 'rounded border border-slate-300 bg-slate-50 text-slate-800 focus:border-blue-500 focus:outline-none' : 'bg-slate-50'
          }`}
        />
      </div>
      <input
        id={id}
        type="tel"
        inputMode="numeric"
        maxLength={legacyInvalidDigits ? undefined : 10}
        disabled={disabled}
        placeholder={placeholder}
        value={parsed.digits}
        onChange={handleDigitsChange}
        onBlur={onBlur}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        className={`${heightCls} flex-1 font-mono ${
          compact ? 'w-full rounded border border-slate-300 bg-white px-2.5 text-slate-800 focus:border-blue-500 focus:outline-none' : ''
        }`}
      />
    </div>
  );
}
