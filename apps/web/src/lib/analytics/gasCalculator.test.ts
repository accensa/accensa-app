import { describe, expect, it } from 'vitest';
import {
  aggregateGasFees,
  formatFeeToVolumeRatio,
  gasCsvExport,
  gasCsvFilename,
  gasLogToCsv,
  parseGasFeeLogEntry,
  stroopsToXlm,
  traditionalCardFeeForVolume,
  type GasFeeLogEntry,
} from './gasCalculator';

const entry = (
  txHash: string,
  feeStroops: bigint,
  timestamp: string,
  amount = '10',
): GasFeeLogEntry => ({ txHash, ledger: 42, feeStroops, timestamp, amount });

describe('parseGasFeeLogEntry', () => {
  it('parses a receipt with a numeric or string fee', () => {
    const fromNumber = parseGasFeeLogEntry({
      txHash: 'a'.repeat(64),
      ledger: 42,
      fee: 100,
      timestamp: '2026-09-01T10:00:00Z',
      amount: '10',
    });
    expect(fromNumber.feeStroops).toBe(100n);
    expect(fromNumber.ledger).toBe(42);

    const fromString = parseGasFeeLogEntry({
      txHash: 'a'.repeat(64),
      fee: '250',
      timestamp: '2026-09-01T10:00:00Z',
    });
    expect(fromString.feeStroops).toBe(250n);
    expect(fromString.amount).toBeNull();
  });

  it('rejects malformed receipts', () => {
    expect(() => parseGasFeeLogEntry({ fee: 100, timestamp: '2026-09-01T10:00:00Z' })).toThrow();
    expect(() =>
      parseGasFeeLogEntry({ txHash: 'a'.repeat(64), fee: -5, timestamp: '2026-09-01T10:00:00Z' }),
    ).toThrow();
    expect(() =>
      parseGasFeeLogEntry({ txHash: 'a'.repeat(64), fee: 100, timestamp: 'not-a-date' }),
    ).toThrow();
  });

  it('requires a txHash', () => {
    expect(() =>
      parseGasFeeLogEntry({ ledger: 1, fee: 100, timestamp: '2026-01-01T00:00:00Z' }),
    ).toThrow('GasCalculator: receipt is missing txHash');
  });
});

describe('aggregateGasFees', () => {
  it('sums fees exactly in stroops', () => {
    const aggregate = aggregateGasFees([
      entry('a'.repeat(64), 100n, '2026-09-01T10:00:00Z'),
      entry('b'.repeat(64), 100n, '2026-09-02T10:00:00Z'),
      entry('c'.repeat(64), 300n, '2026-09-02T12:00:00Z'),
    ]);
    expect(aggregate.totalStroops).toBe(500n);
    expect(aggregate.transactions).toBe(3);
    expect(aggregate.averageStroopsPerTx).toBe(166n); // 500 / 3 floored
  });

  it('computes the fee-to-volume ratio', () => {
    const aggregate = aggregateGasFees([entry('a'.repeat(64), 100n, '2026-09-01T10:00:00Z', '10')]);
    // 100 stroops of fee on 10 XLM (100_000_000 stroops) of volume.
    expect(aggregate.volumeStroops).toBe(100_000_000n);
    expect(aggregate.feeToVolumeRatio).toBeCloseTo(0.000001, 12);
  });

  it('returns a null ratio when no volume is known', () => {
    const aggregate = aggregateGasFees([
      {
        txHash: 'a'.repeat(64),
        ledger: null,
        feeStroops: 100n,
        timestamp: '2026-09-01T10:00:00Z',
        amount: null,
      },
    ]);
    expect(aggregate.feeToVolumeRatio).toBeNull();
  });

  it('aggregates a log of 200,000 entries without overflowing the argument limit', () => {
    const days = ['2026-09-02', '2026-09-01', '2026-09-03'];
    const log = Array.from({ length: 200_000 }, (_, i) =>
      entry('a'.repeat(64), 100n, `${days[i % days.length]}T10:00:00Z`),
    );

    const aggregate = aggregateGasFees(log);

    expect(aggregate.totalStroops).toBe(20_000_000n);
    expect(aggregate.transactions).toBe(200_000);
    // Both bounds come from a log that is not in date order.
    expect(aggregate.buckets.map((bucket) => bucket.day)).toEqual(
      ['2026-09-01', '2026-09-02', '2026-09-03'].map((day) => `${day}T00:00:00.000Z`),
    );
  });

  it('fills gap days with zero-fee buckets', () => {
    const aggregate = aggregateGasFees([
      entry('a'.repeat(64), 100n, '2026-09-01T10:00:00Z'),
      entry('b'.repeat(64), 100n, '2026-09-03T10:00:00Z'),
    ]);
    expect(aggregate.buckets).toHaveLength(3);
    expect(aggregate.buckets[1].totalStroops).toBe(0n);
    expect(aggregate.buckets[1].transactions).toBe(0);
    expect(aggregate.buckets[0].fraction).toBe(1);
    expect(aggregate.buckets[1].fraction).toBe(0);
  });

  it('handles an empty log', () => {
    const aggregate = aggregateGasFees([]);
    expect(aggregate.totalStroops).toBe(0n);
    expect(aggregate.transactions).toBe(0);
    expect(aggregate.averageStroopsPerTx).toBeNull();
    expect(aggregate.buckets).toHaveLength(0);
  });
});

describe('stroopsToXlm', () => {
  it('formats stroops as an XLM decimal string', () => {
    expect(stroopsToXlm(100n)).toBe('0.0000100');
    expect(stroopsToXlm(1_234_567_890n)).toBe('123.4567890');
  });

  it('formats 12_345_678 stroops to seven decimals', () => {
    expect(stroopsToXlm(12_345_678n)).toBe('1.2345678');
  });
});

describe('formatFeeToVolumeRatio', () => {
  it('formats tiny ratios without rounding them to zero', () => {
    expect(formatFeeToVolumeRatio(0.000001)).toBe('0.0001%');
    expect(formatFeeToVolumeRatio(0.029)).toBe('2.9000%');
    expect(formatFeeToVolumeRatio(0)).toBe('0%');
    expect(formatFeeToVolumeRatio(null)).toBe('—');
  });

  it('pins null, zero, tiny and half ratios', () => {
    expect(formatFeeToVolumeRatio(null)).toBe('—');
    expect(formatFeeToVolumeRatio(0)).toBe('0%');
    expect(formatFeeToVolumeRatio(1e-7)).toBe('<0.0001%');
    expect(formatFeeToVolumeRatio(0.5)).toBe('50.0000%');
  });
});

describe('traditionalCardFeeForVolume', () => {
  it('charges 2.9% + 30¢ per transaction for 1 and 100 transactions', () => {
    // 1,000 XLM = 10^10 stroops: 2.9% = 29 XLM (290_000_000 stroops).
    // 1 tx:   29 XLM + (1 * 0.30 XLM)   = 29.30 XLM (293_000_000 stroops).
    // 100 tx: 29 XLM + (100 * 0.30 XLM) = 59.00 XLM (590_000_000 stroops).
    expect(traditionalCardFeeForVolume(10_000_000_000n, 1)).toBe(293_000_000n);
    expect(traditionalCardFeeForVolume(10_000_000_000n, 100)).toBe(590_000_000n);
  });

  it('defaults to 1 transaction and supports zero transactions', () => {
    expect(traditionalCardFeeForVolume(0n)).toBe(3_000_000n);
    expect(traditionalCardFeeForVolume(1000n)).toBe(3_000_029n);
    expect(traditionalCardFeeForVolume(0n, 0)).toBe(0n);
  });

  it('rejects negative or non-integer transaction counts', () => {
    expect(() => traditionalCardFeeForVolume(1000n, -1)).toThrow(RangeError);
    expect(() => traditionalCardFeeForVolume(1000n, 1.5)).toThrow(RangeError);
  });
});

describe('gasLogToCsv', () => {
  it('writes a header row even for an empty log', () => {
    const csv = gasLogToCsv([]);
    expect(csv).toContain('Transaction Hash,Ledger,Timestamp,Fee (stroops),Fee (XLM),Amount');
  });

  it('serializes one row per entry with exact stroop values', () => {
    const csv = gasLogToCsv([entry('a'.repeat(64), 100n, '2026-09-01T10:00:00Z', '10')]);
    expect(csv).toContain(`${'a'.repeat(64)},42,2026-09-01T10:00:00Z,100,0.0000100,10`);
  });

  it('escapes fields that would break CSV', () => {
    const csv = gasLogToCsv([entry('hash,with,commas', 100n, '2026-09-01T10:00:00Z')]);
    expect(csv).toContain('"hash,with,commas"');
  });

  it('prepends the UTF-8 BOM for the export', () => {
    expect(gasCsvExport([]).charCodeAt(0)).toBe(0xfeff);
  });

  it('ends with CRLF and one header line for an empty log', () => {
    const csv = gasLogToCsv([]);
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csv.split('\r\n').filter(Boolean)).toHaveLength(1);
  });

  it('neutralizes formula prefixes in free-text cells and keeps fees numeric', () => {
    const csv = gasLogToCsv([
      entry('=CMD|"/C calc"!A0', 100n, '2026-09-01T10:00:00Z', '=1+1'),
      entry('+2+3', 200n, '@2026-09-02T10:00:00Z', '-10'),
      entry('-badhash', 300n, '+2026-09-03T10:00:00Z', '@SUM(A1:A2)'),
      entry('@mention', 400n, '-2026-09-04T10:00:00Z', '+5.5'),
    ]);

    const lines = csv.split('\r\n').filter(Boolean);
    expect(lines[0]).toBe('Transaction Hash,Ledger,Timestamp,Fee (stroops),Fee (XLM),Amount');
    expect(lines).toHaveLength(5);

    const parseRow = (line: string): string[] => {
      const cells: string[] = [];
      let current = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
          if (ch === '"' && line[i + 1] === '"') {
            current += '"';
            i++;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            current += ch;
          }
        } else if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          cells.push(current);
          current = '';
        } else {
          current += ch;
        }
      }
      cells.push(current);
      return cells;
    };

    const row1 = parseRow(lines[1]!);
    expect(row1).toEqual([
      '\'=CMD|"/C calc"!A0',
      '42',
      '2026-09-01T10:00:00Z',
      '100',
      '0.0000100',
      "'=1+1",
    ]);

    const row2 = parseRow(lines[2]!);
    expect(row2).toEqual(["'+2+3", '42', "'@2026-09-02T10:00:00Z", '200', '0.0000200', "'-10"]);

    const row3 = parseRow(lines[3]!);
    expect(row3).toEqual([
      "'-badhash",
      '42',
      "'+2026-09-03T10:00:00Z",
      '300',
      '0.0000300',
      "'@SUM(A1:A2)",
    ]);

    const row4 = parseRow(lines[4]!);
    expect(row4).toEqual([
      "'@mention",
      '42',
      "'-2026-09-04T10:00:00Z",
      '400',
      '0.0000400',
      "'+5.5",
    ]);
  });
});

describe('gasCsvFilename', () => {
  it('formats a fixed local date as accensa_gas_fees_YYYY-MM-DD.csv', () => {
    expect(gasCsvFilename(new Date(2026, 0, 5))).toBe('accensa_gas_fees_2026-01-05.csv');
  });
});
