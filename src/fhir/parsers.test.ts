import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_DEMO_DATA,
  parseAllergies,
  parseEncounters,
  parseConditions,
  parseMedications,
  parseObservations,
  parsePatient,
} from './parsers';

describe('parsePatient', () => {
  it('應正確解析含 official 英文姓名與 MRN 的 Patient 資源', () => {
    const patient = parsePatient({
      resourceType: 'Patient',
      id: 'pat-101',
      name: [
        { use: 'nickname', text: 'Nick' },
        { use: 'official', family: 'Chen', given: ['Ya-Ting'] },
      ],
      gender: 'female',
      birthDate: '1985-09-20',
      identifier: [
        {
          type: { coding: [{ code: 'MR' }] },
          value: 'MRN-889900',
        },
      ],
    });

    expect(patient).toEqual({
      id: 'pat-101',
      displayName: 'Chen, Ya-Ting',
      gender: 'female',
      birthDate: '1985-09-20',
      mrn: 'MRN-889900',
    });
  });

  it('應正確解析中文姓與名並組裝為無空白中文全名', () => {
    const patient = parsePatient({
      id: 'pat-zh',
      name: [{ family: '林', given: ['韋廷'] }],
    });

    expect(patient.displayName).toBe('林韋廷');
  });

  it('當輸入為 null、undefined 或缺失姓名欄位時應安全降級並提供非空 displayName', () => {
    const fromNull = parsePatient(null);
    const fromEmpty = parsePatient({});
    const fromEmptyName = parsePatient({ id: 'p-empty', name: [{}] });

    expect(fromNull.displayName.length).toBeGreaterThan(0);
    expect(fromEmpty.displayName.length).toBeGreaterThan(0);
    expect(fromEmptyName.displayName.length).toBeGreaterThan(0);
    expect(fromEmpty.gender).toBe('unknown');
    expect(fromEmpty.mrn).toBe('N/A');
  });
});

describe('parseObservations', () => {
  it('應依據 valueQuantity 與 referenceRange[0].low/high 正確計算 high、low、normal、unknown 旗標', () => {
    const bundle = {
      resourceType: 'Bundle',
      entry: [
        {
          resource: {
            resourceType: 'Observation',
            id: 'obs-high',
            code: { text: 'HbA1c' },
            valueQuantity: { value: 7.8, unit: '%' },
            referenceRange: [{ low: { value: 4.0 }, high: { value: 5.6 } }],
            effectiveDateTime: '2026-11-28',
          },
        },
        {
          resource: {
            resourceType: 'Observation',
            id: 'obs-low',
            code: { coding: [{ display: 'Potassium' }] },
            valueQuantity: { value: 3.1, unit: 'mmol/L' },
            referenceRange: [{ low: { value: 3.5 }, high: { value: 5.1 } }],
            effectiveDateTime: '2026-11-28',
          },
        },
        {
          resource: {
            resourceType: 'Observation',
            id: 'obs-normal',
            code: { text: 'Creatinine' },
            valueQuantity: { value: 1.2, unit: 'mg/dL' },
            referenceRange: [{ low: { value: 0.6 }, high: { value: 1.2 } }],
            effectiveDateTime: '2026-11-28',
          },
        },
        {
          resource: {
            resourceType: 'Observation',
            id: 'obs-unknown-range',
            code: { text: 'Note Lab' },
            valueQuantity: { value: 42, unit: 'U/L' },
          },
        },
        {
          resource: {
            resourceType: 'Observation',
            id: 'obs-unknown-string',
            code: { text: 'Urine Color' },
            valueString: 'Amber',
            referenceRange: [{ low: { value: 1 }, high: { value: 5 } }],
          },
        },
      ],
    };

    const items = parseObservations(bundle);
    expect(items).toHaveLength(5);
    expect(items[0].flag).toBe('high');
    expect(items[1].flag).toBe('low');
    expect(items[2].flag).toBe('normal');
    expect(items[3].flag).toBe('unknown');
    expect(items[4].flag).toBe('unknown');
    expect(items[4].value).toBe('Amber');
  });

  it('當 Bundle 為 null、空物件或含有非 Observation 資源時應安全處理', () => {
    expect(parseObservations(null)).toEqual([]);
    expect(parseObservations({})).toEqual([]);
    const filtered = parseObservations({
      entry: [
        { resource: { resourceType: 'OperationOutcome' } },
        { resource: null },
        { resource: { resourceType: 'Observation', id: 'o1' } },
      ],
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].name).toBe('Unknown Observation');
    expect(filtered[0].flag).toBe('unknown');
  });
});

describe('parseMedications', () => {
  it('應解析 MedicationRequest 的藥名、狀態與劑量說明並防禦缺失欄位', () => {
    const meds = parseMedications({
      resourceType: 'Bundle',
      entry: [
        {
          resource: {
            resourceType: 'MedicationRequest',
            id: 'med-1',
            status: 'active',
            medicationCodeableConcept: { text: 'Metformin 500 mg' },
            dosageInstruction: [{ text: '500 mg twice daily' }],
          },
        },
        {
          resource: {
            resourceType: 'MedicationRequest',
            id: 'med-2',
            medicationReference: { display: 'Lisinopril 10 mg' },
          },
        },
      ],
    });

    expect(meds).toEqual([
      {
        id: 'med-1',
        name: 'Metformin 500 mg',
        status: 'active',
        dosage: '500 mg twice daily',
      },
      {
        id: 'med-2',
        name: 'Lisinopril 10 mg',
        status: 'unknown',
        dosage: 'N/A',
      },
    ]);
    expect(parseMedications(undefined)).toEqual([]);
  });
});

describe('parseConditions', () => {
  it('應解析 Condition 的診斷名稱、臨床狀態與紀錄日期並防禦缺失欄位', () => {
    const conditions = parseConditions({
      resourceType: 'Bundle',
      entry: [
        {
          resource: {
            resourceType: 'Condition',
            id: 'cond-1',
            code: { coding: [{ display: 'Type 2 diabetes mellitus' }] },
            clinicalStatus: { coding: [{ code: 'active' }] },
            recordedDate: '2024-01-15',
          },
        },
        {
          resource: {
            resourceType: 'Condition',
          },
        },
      ],
    });

    expect(conditions).toEqual([
      {
        id: 'cond-1',
        name: 'Type 2 diabetes mellitus',
        status: 'active',
        recordedDate: '2024-01-15',
      },
      {
        id: 'cond-2',
        name: 'Unknown Condition',
        status: 'unknown',
        recordedDate: 'unknown',
      },
    ]);
    expect(parseConditions(null)).toEqual([]);
  });
});

describe('SYNTHETIC_DEMO_DATA', () => {
  it('應符合 100% 合成病患資料規格：至少 5 項檢驗（含偏高 HbA1c 與偏低 Potassium）、2 項用藥與 2 項診斷', () => {
    expect(SYNTHETIC_DEMO_DATA.source).toBe('synthetic-demo');
    expect(SYNTHETIC_DEMO_DATA.patient.displayName).toContain('Synthetic');
    expect(SYNTHETIC_DEMO_DATA.observations.length).toBeGreaterThanOrEqual(5);

    const hba1c = SYNTHETIC_DEMO_DATA.observations.find((o) => /hba1c/i.test(o.name));
    const potassium = SYNTHETIC_DEMO_DATA.observations.find((o) => /potassium/i.test(o.name));
    expect(hba1c?.flag).toBe('high');
    expect(potassium?.flag).toBe('low');

    expect(SYNTHETIC_DEMO_DATA.medications.length).toBeGreaterThanOrEqual(2);
    expect(SYNTHETIC_DEMO_DATA.conditions.length).toBeGreaterThanOrEqual(2);
  });
});

describe('parseAllergies / parseEncounters (P01 slice 0)', () => {
  it('sorts high-criticality allergies first', () => {
    const out = parseAllergies({
      resourceType: 'Bundle',
      entry: [
        { resource: { resourceType: 'AllergyIntolerance', id: 'a1', code: { text: 'Peanut' }, criticality: 'low', category: ['food'] } },
        { resource: { resourceType: 'AllergyIntolerance', id: 'a2', code: { text: 'Penicillin' }, criticality: 'high', category: ['medication'] } },
      ],
    });
    expect(out[0].id).toBe('a2');
    expect(out[0].criticality).toBe('high');
  });

  it('sorts encounters newest first and formats dates', () => {
    const out = parseEncounters({
      resourceType: 'Bundle',
      entry: [
        { resource: { resourceType: 'Encounter', id: 'e1', status: 'finished', period: { start: '2025-01-01T09:00:00+08:00' } } },
        { resource: { resourceType: 'Encounter', id: 'e2', status: 'finished', type: [{ text: '門診' }], period: { start: '2026-01-01T09:00:00+08:00' } } },
      ],
    });
    expect(out[0].id).toBe('e2');
    expect(out[0].start).toBe('2026-01-01');
    expect(out[0].type).toBe('門診');
  });

  it('demo data carries allergies and encounters', () => {
    expect(SYNTHETIC_DEMO_DATA.allergies.some((a) => a.criticality === 'high')).toBe(true);
    expect(SYNTHETIC_DEMO_DATA.encounters.length).toBeGreaterThanOrEqual(1);
  });
});
