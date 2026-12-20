import type { RiskLevel, ScanFinding } from '../../db/schema.ts';

function maskPreview(value: string): string {
  const clean = value.replace(/\s+/g, '');
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

/**
 * Standard Luhn algorithm checksum verification to prevent false-positive card alerts.
 */
export function passesLuhnCheck(digits: string): boolean {
  const cleaned = digits.replace(/\D/g, '');
  if (cleaned.length < 13 || cleaned.length > 19) return false;
  if (/^(\d)\1+$/.test(cleaned)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = cleaned.length - 1; i >= 0; i--) {
    let digit = Number(cleaned[i]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Compute Shannon entropy (bits per character) for detecting high-entropy secret tokens.
 */
export function shannonEntropy(value: string): number {
  if (!value) return 0;
  const freq = new Map<string, number>();
  for (const ch of value) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = value.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

interface ScanPattern {
  kind: ScanFinding['kind'];
  severity: ScanFinding['severity'];
  label: string;
  regex: RegExp;
  validator?: (match: string) => boolean;
}

const PATTERNS: ScanPattern[] = [
  {
    kind: 'PRIVATE_KEY',
    severity: 'CRITICAL',
    label: 'Private Cryptographic Key Block',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    kind: 'API_KEY',
    severity: 'CRITICAL',
    label: 'API Key / Cloud Access Token',
    regex: /\b(?:sk-[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{32,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,})\b/g,
  },
  {
    kind: 'JWT',
    severity: 'HIGH',
    label: 'JSON Web Token (JWT)',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    kind: 'CREDIT_CARD',
    severity: 'CRITICAL',
    label: 'Payment Card Number (Luhn-Verified)',
    regex: /\b(?:\d[ -]?){13,18}\d\b/g,
    validator: passesLuhnCheck,
  },
  {
    kind: 'SSN',
    severity: 'HIGH',
    label: 'Social Security Number Pattern',
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    kind: 'EMAIL',
    severity: 'LOW',
    label: 'Email Address (PII)',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
];

function computeRiskLevel(findings: ScanFinding[]): RiskLevel {
  if (findings.some((f) => f.severity === 'CRITICAL')) return 'CRITICAL';
  if (findings.some((f) => f.severity === 'HIGH')) return 'HIGH';
  if (findings.some((f) => f.severity === 'LOW')) return 'LOW';
  return 'CLEAN';
}

/**
 * Scan unencrypted text content deterministically for leaked credentials and PII.
 */
export function scanSensitiveContent(content: string): {
  riskLevel: RiskLevel;
  findings: ScanFinding[];
} {
  if (!content || content.trim().length === 0) {
    return { riskLevel: 'CLEAN', findings: [] };
  }

  const findings: ScanFinding[] = [];
  const grouped = new Map<string, ScanFinding>();
  const lines = content.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const lineNum = lineIdx + 1;

    for (const pattern of PATTERNS) {
      pattern.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.regex.exec(line)) !== null) {
        const value = match[0];
        if (pattern.validator && !pattern.validator(value)) continue;

        const key = pattern.kind;
        const existing = grouped.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          grouped.set(key, {
            kind: pattern.kind,
            severity: pattern.severity,
            label: pattern.label,
            preview: maskPreview(value),
            line: lineNum,
            count: 1,
          });
        }
      }
    }

    // High-entropy quoted secret assignment check (e.g. secret = "...")
    const assignMatch = line.match(
      /(?:secret|token|password|passwd|api_key|apikey)\s*[:=]\s*["']([^"']{18,120})["']/i,
    );
    if (assignMatch) {
      const candidate = assignMatch[1];
      if (
        !candidate.startsWith('[REDACTED:') &&
        shannonEntropy(candidate) >= 3.6 &&
        !grouped.has('HIGH_ENTROPY')
      ) {
        grouped.set('HIGH_ENTROPY', {
          kind: 'HIGH_ENTROPY',
          severity: 'HIGH',
          label: 'High-Entropy Assigned Secret',
          preview: maskPreview(candidate),
          line: lineNum,
          count: 1,
        });
      }
    }
  }

  for (const item of grouped.values()) {
    findings.push(item);
  }

  const severityWeight = { CRITICAL: 3, HIGH: 2, LOW: 1 };
  findings.sort((a, b) => severityWeight[b.severity] - severityWeight[a.severity]);

  return {
    riskLevel: computeRiskLevel(findings),
    findings,
  };
}

/**
 * Redact all detected PII/secret occurrences in plain text, preserving line structure
 * so Version Diffs cleanly highlight every sanitized value.
 */
export function redactSensitiveContent(content: string): {
  redactedText: string;
  replacementsCount: number;
} {
  let output = content;
  let replacementsCount = 0;

  for (const pattern of PATTERNS) {
    const fresh = new RegExp(pattern.regex.source, pattern.regex.flags);
    output = output.replace(fresh, (match) => {
      if (pattern.validator && !pattern.validator(match)) {
        return match;
      }
      replacementsCount += 1;
      return `[REDACTED:${pattern.kind}]`;
    });
  }

  output = output.replace(
    /((?:secret|token|password|passwd|api_key|apikey)\s*[:=]\s*["'])([^"']{18,120})(["'])/gi,
    (full, prefix: string, value: string, suffix: string) => {
      if (value.startsWith('[REDACTED:')) return full;
      if (shannonEntropy(value) >= 3.6) {
        replacementsCount += 1;
        return `${prefix}[REDACTED:HIGH_ENTROPY]${suffix}`;
      }
      return full;
    },
  );

  return { redactedText: output, replacementsCount };
}
