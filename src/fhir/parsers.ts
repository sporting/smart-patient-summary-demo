import type {
  AllergyItem,
  ConditionItem,
  EncounterItem,
  LabObservation,
  MedicationItem,
  ObservationFlag,
  PatientDashboardData,
  PatientSummary,
} from '../contracts/types';

type UnknownRecord = Record<string, unknown>;

/**
 * 判斷值是否為非空字串。
 */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * 判斷值是否為一般物件（排除 null 與陣列）。
 */
function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 安全將輸入轉換為有限數值，若無法轉換則回傳 null。
 */
function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (isNonEmptyString(value)) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

/**
 * 從 FHIR CodeableConcept 物件萃取顯示名稱（優先順序：text -> coding.display -> coding.code）。
 */
function extractCodeDisplay(codeable: unknown, fallback: string): string {
  if (!isRecord(codeable)) {
    return fallback;
  }

  if (isNonEmptyString(codeable.text)) {
    return codeable.text.trim();
  }

  if (Array.isArray(codeable.coding)) {
    for (const item of codeable.coding) {
      if (isRecord(item) && isNonEmptyString(item.display)) {
        return item.display.trim();
      }
    }
    for (const item of codeable.coding) {
      if (isRecord(item) && isNonEmptyString(item.code)) {
        return item.code.trim();
      }
    }
  }

  return fallback;
}

/**
 * 從 FHIR Bundle 安全萃取指定 resourceType 的資源陣列。
 */
function extractBundleResources(bundle: unknown, expectedType: string): UnknownRecord[] {
  if (Array.isArray(bundle)) {
    return bundle.filter(
      (item): item is UnknownRecord =>
        isRecord(item) && (!isNonEmptyString(item.resourceType) || item.resourceType === expectedType),
    );
  }

  if (!isRecord(bundle)) {
    return [];
  }

  // 若呼叫端誤傳單一資源而非 Bundle，仍安全容錯處理
  if (bundle.resourceType === expectedType && !Array.isArray(bundle.entry)) {
    return [bundle];
  }

  if (!Array.isArray(bundle.entry)) {
    return [];
  }

  const resources: UnknownRecord[] = [];
  for (const entry of bundle.entry) {
    if (!isRecord(entry) || !isRecord(entry.resource)) {
      continue;
    }
    const res = entry.resource;
    if (!isNonEmptyString(res.resourceType) || res.resourceType === expectedType) {
      resources.push(res);
    }
  }

  return resources;
}

/**
 * 從 FHIR HumanName 物件組裝病患顯示姓名（支援中英文與缺失欄位降級）。
 */
function formatHumanName(nameObj: UnknownRecord): string {
  if (isNonEmptyString(nameObj.text)) {
    return nameObj.text.trim();
  }

  const family = isNonEmptyString(nameObj.family) ? nameObj.family.trim() : '';
  let given = '';
  if (Array.isArray(nameObj.given)) {
    given = nameObj.given
      .filter(isNonEmptyString)
      .map((part) => part.trim())
      .join(' ');
  } else if (isNonEmptyString(nameObj.given)) {
    given = nameObj.given.trim();
  }

  if (family && given) {
    // 若含中日韓字元，依中文姓名習慣以「姓+名」相接；否則以「Family, Given」呈現
    const hasCjk = /[\u4e00-\u9fff]/.test(`${family}${given}`);
    return hasCjk ? `${family}${given}` : `${family}, ${given}`;
  }

  return family || given;
}

/**
 * 從 Patient.identifier 萃取病歷號（MRN），優先比對 type=MR。
 */
function extractMrn(identifiers: unknown): string {
  if (!Array.isArray(identifiers)) {
    return 'N/A';
  }

  let fallbackValue = '';
  for (const item of identifiers) {
    if (!isRecord(item) || !isNonEmptyString(item.value)) {
      continue;
    }
    const val = item.value.trim();
    if (!fallbackValue) {
      fallbackValue = val;
    }

    if (isRecord(item.type)) {
      if (isNonEmptyString(item.type.text) && /mrn|medical record/i.test(item.type.text)) {
        return val;
      }
      if (Array.isArray(item.type.coding)) {
        const isMr = item.type.coding.some(
          (coding) => isRecord(coding) && isNonEmptyString(coding.code) && coding.code.trim().toUpperCase() === 'MR',
        );
        if (isMr) {
          return val;
        }
      }
    }
  }

  return fallbackValue || 'N/A';
}

/**
 * 解析 FHIR R4 Patient 資源為病患基本資料摘要，確保缺失欄位時仍回傳非空安全預設值。
 */
export function parsePatient(raw: any): PatientSummary {
  if (!isRecord(raw)) {
    return {
      id: 'unknown',
      displayName: 'Unknown Patient',
      gender: 'unknown',
      birthDate: 'unknown',
      mrn: 'N/A',
    };
  }

  const id = isNonEmptyString(raw.id) ? raw.id.trim() : 'unknown';

  let displayName = '';
  const nameEntries: UnknownRecord[] = Array.isArray(raw.name)
    ? raw.name.filter(isRecord)
    : isRecord(raw.name)
      ? [raw.name]
      : [];

  // 優先採用 use === 'official' 的姓名紀錄，其次依序尋找可用姓名
  const orderedNames = [
    ...nameEntries.filter((n) => n.use === 'official'),
    ...nameEntries.filter((n) => n.use !== 'official'),
  ];

  for (const entry of orderedNames) {
    const formatted = formatHumanName(entry);
    if (formatted) {
      displayName = formatted;
      break;
    }
  }

  return {
    id,
    displayName: displayName || 'Unknown Patient',
    gender: isNonEmptyString(raw.gender) ? raw.gender.trim() : 'unknown',
    birthDate: isNonEmptyString(raw.birthDate) ? raw.birthDate.trim() : 'unknown',
    mrn: extractMrn(raw.identifier),
  };
}

/**
 * 依據 valueQuantity 數值與 referenceRange[0].low/high 計算檢驗異常旗標。
 */
function computeObservationFlag(numericValue: number | null, low: number | null, high: number | null): ObservationFlag {
  if (numericValue === null || (low === null && high === null)) {
    return 'unknown';
  }
  if (high !== null && numericValue > high) {
    return 'high';
  }
  if (low !== null && numericValue < low) {
    return 'low';
  }
  return 'normal';
}

/**
 * 格式化參考區間字串。
 */
function formatReferenceRange(rangeObj: unknown, low: number | null, high: number | null, fallbackUnit: string): string {
  if (isRecord(rangeObj) && isNonEmptyString(rangeObj.text)) {
    return rangeObj.text.trim();
  }

  const rangeUnit =
    isRecord(rangeObj) && isRecord(rangeObj.low) && isNonEmptyString(rangeObj.low.unit)
      ? rangeObj.low.unit.trim()
      : isRecord(rangeObj) && isRecord(rangeObj.high) && isNonEmptyString(rangeObj.high.unit)
        ? rangeObj.high.unit.trim()
        : fallbackUnit;

  const unitSuffix = rangeUnit ? ` ${rangeUnit}` : '';

  if (low !== null && high !== null) {
    return `${low} - ${high}${unitSuffix}`;
  }
  if (low !== null) {
    return `>= ${low}${unitSuffix}`;
  }
  if (high !== null) {
    return `<= ${high}${unitSuffix}`;
  }

  return 'N/A';
}

function formatDisplayNumber(num: number): number {
  return Number(num.toFixed(2));
}

function normalizeUnit(rawUnit: string): string {
  const trimmed = rawUnit.trim();
  if (trimmed === 'mm[Hg]') {
    return 'mmHg';
  }
  return trimmed;
}

function formatDisplayDate(rawDate: string): string {
  const m = rawDate.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : rawDate;
}

function componentLoincCode(comp: UnknownRecord): string {
  if (!isRecord(comp.code) || !Array.isArray(comp.code.coding)) {
    return '';
  }
  for (const coding of comp.code.coding) {
    if (isRecord(coding) && isNonEmptyString(coding.code)) {
      return coding.code.trim();
    }
  }
  return '';
}

/**
 * 解析 FHIR R4 Observation Bundle 為檢驗與生命徵象列表，含參考區間高低標示。
 */
export function parseObservations(bundle: any): LabObservation[] {
  const resources = extractBundleResources(bundle, 'Observation');

  const parsedWithSortKey = resources.map((obs, index) => {
    const id = isNonEmptyString(obs.id) ? obs.id.trim() : `obs-${index + 1}`;
    const name = extractCodeDisplay(obs.code, 'Unknown Observation');

    let value: string | number = 'N/A';
    let numericValue: number | null = null;
    let unit = '';

    if (isRecord(obs.valueQuantity)) {
      const parsedNum = parseFiniteNumber(obs.valueQuantity.value);
      if (parsedNum !== null) {
        numericValue = parsedNum;
        value = formatDisplayNumber(parsedNum);
      } else if (isNonEmptyString(obs.valueQuantity.value)) {
        value = obs.valueQuantity.value.trim();
      }

      if (isNonEmptyString(obs.valueQuantity.unit)) {
        unit = normalizeUnit(obs.valueQuantity.unit);
      } else if (isNonEmptyString(obs.valueQuantity.code)) {
        unit = normalizeUnit(obs.valueQuantity.code);
      }
    } else if (isNonEmptyString(obs.valueString)) {
      value = obs.valueString.trim();
    } else if (isRecord(obs.valueCodeableConcept)) {
      value = extractCodeDisplay(obs.valueCodeableConcept, 'N/A');
    } else if (typeof obs.valueInteger === 'number' && Number.isFinite(obs.valueInteger)) {
      numericValue = obs.valueInteger;
      value = obs.valueInteger;
    } else if (typeof obs.valueBoolean === 'boolean') {
      value = String(obs.valueBoolean);
    } else if (Array.isArray(obs.component) && obs.component.length > 0) {
      // 處理如血壓等僅於 component 帶有數值的 Observation：依 LOINC 8480-6 (收縮壓) / 8462-4 (舒張壓) 排序
      const validComps = obs.component.filter((c): c is UnknownRecord => isRecord(c) && isRecord(c.valueQuantity));
      const hasBpCodes = validComps.some((c) => {
        const code = componentLoincCode(c);
        return code === '8480-6' || code === '8462-4';
      });
      const orderedComps = hasBpCodes
        ? [...validComps].sort((a, b) => {
            const rank = (c: UnknownRecord) => {
              const code = componentLoincCode(c);
              if (code === '8480-6') return 0; // Systolic first
              if (code === '8462-4') return 1; // Diastolic second
              return 2;
            };
            return rank(a) - rank(b);
          })
        : validComps;

      const parts: string[] = [];
      let compUnit = '';
      for (const comp of orderedComps) {
        const vq = comp.valueQuantity as UnknownRecord;
        const compNum = parseFiniteNumber(vq.value);
        if (compNum !== null) {
          parts.push(String(formatDisplayNumber(compNum)));
        }
        if (!compUnit && isNonEmptyString(vq.unit)) {
          compUnit = normalizeUnit(vq.unit);
        } else if (!compUnit && isNonEmptyString(vq.code)) {
          compUnit = normalizeUnit(vq.code);
        }
      }
      if (parts.length > 0) {
        value = parts.join(' / ');
        unit = compUnit;
      }
    }

    const firstRange = Array.isArray(obs.referenceRange) && isRecord(obs.referenceRange[0]) ? obs.referenceRange[0] : null;
    const low = firstRange && isRecord(firstRange.low) ? parseFiniteNumber(firstRange.low.value) : null;
    const high = firstRange && isRecord(firstRange.high) ? parseFiniteNumber(firstRange.high.value) : null;

    const flag = computeObservationFlag(numericValue, low, high);
    const referenceRange = formatReferenceRange(firstRange, low, high, unit);

    let rawDate = '';
    if (isNonEmptyString(obs.effectiveDateTime)) {
      rawDate = obs.effectiveDateTime.trim();
    } else if (isRecord(obs.effectivePeriod) && isNonEmptyString(obs.effectivePeriod.start)) {
      rawDate = obs.effectivePeriod.start.trim();
    } else if (isNonEmptyString(obs.issued)) {
      rawDate = obs.issued.trim();
    }
    const date = rawDate ? formatDisplayDate(rawDate) : 'unknown';

    return {
      sortKey: rawDate ? Date.parse(rawDate) : Number.NEGATIVE_INFINITY,
      item: {
        id,
        name,
        value,
        unit,
        referenceRange,
        flag,
        date,
      },
    };
  });

  // 預設依檢驗日期由新到舊排序（unknown 排在最後）
  parsedWithSortKey.sort((a, b) => {
    const aValid = Number.isFinite(a.sortKey);
    const bValid = Number.isFinite(b.sortKey);
    if (aValid && bValid) {
      return b.sortKey - a.sortKey;
    }
    if (aValid) return -1;
    if (bValid) return 1;
    return 0;
  });

  return parsedWithSortKey.map((entry) => entry.item);
}

/**
 * 從 MedicationRequest.dosageInstruction 萃取用藥劑量說明。
 */
function extractDosageText(dosageInstruction: unknown): string {
  if (!Array.isArray(dosageInstruction) || !isRecord(dosageInstruction[0])) {
    return 'N/A';
  }

  const first = dosageInstruction[0];
  if (isNonEmptyString(first.text)) {
    return first.text.trim();
  }

  const segments: string[] = [];
  if (Array.isArray(first.doseAndRate) && isRecord(first.doseAndRate[0])) {
    const doseQty = first.doseAndRate[0].doseQuantity;
    if (isRecord(doseQty)) {
      const doseVal = parseFiniteNumber(doseQty.value);
      const doseUnit = isNonEmptyString(doseQty.unit) ? doseQty.unit.trim() : '';
      if (doseVal !== null) {
        segments.push(doseUnit ? `${doseVal} ${doseUnit}` : String(doseVal));
      }
    }
  }

  if (isRecord(first.route)) {
    const routeText = extractCodeDisplay(first.route, '');
    if (routeText) {
      segments.push(routeText);
    }
  }

  if (isRecord(first.timing) && isRecord(first.timing.code)) {
    const timingText = extractCodeDisplay(first.timing.code, '');
    if (timingText) {
      segments.push(timingText);
    }
  }

  return segments.length > 0 ? segments.join(' ') : 'N/A';
}

/**
 * 解析 FHIR R4 MedicationRequest Bundle 為用藥紀錄列表。
 */
export function parseMedications(bundle: any): MedicationItem[] {
  const resources = extractBundleResources(bundle, 'MedicationRequest');

  return resources.map((med, index) => {
    const id = isNonEmptyString(med.id) ? med.id.trim() : `med-${index + 1}`;

    let name = extractCodeDisplay(med.medicationCodeableConcept, '');
    if (!name && isRecord(med.medicationReference) && isNonEmptyString(med.medicationReference.display)) {
      name = med.medicationReference.display.trim();
    }

    return {
      id,
      name: name || 'Unknown Medication',
      status: isNonEmptyString(med.status) ? med.status.trim() : 'unknown',
      dosage: extractDosageText(med.dosageInstruction),
    };
  });
}

/**
 * 解析 FHIR R4 Condition Bundle 為診斷／健康狀況列表。
 */
export function parseConditions(bundle: any): ConditionItem[] {
  const resources = extractBundleResources(bundle, 'Condition');

  return resources.map((cond, index) => {
    const id = isNonEmptyString(cond.id) ? cond.id.trim() : `cond-${index + 1}`;
    const name = extractCodeDisplay(cond.code, 'Unknown Condition');
    const status = extractCodeDisplay(cond.clinicalStatus, 'unknown');

    let recordedDate = 'unknown';
    if (isNonEmptyString(cond.recordedDate)) {
      recordedDate = cond.recordedDate.trim();
    } else if (isNonEmptyString(cond.onsetDateTime)) {
      recordedDate = cond.onsetDateTime.trim();
    } else if (isRecord(cond.onsetPeriod) && isNonEmptyString(cond.onsetPeriod.start)) {
      recordedDate = cond.onsetPeriod.start.trim();
    }

    return {
      id,
      name,
      status,
      recordedDate,
    };
  });
}


/**
 * 解析過敏／不耐症 Bundle（TW Core AllergyIntolerance），high criticality 置頂。
 */
export function parseAllergies(bundle: unknown): AllergyItem[] {
  return extractBundleResources(bundle, 'AllergyIntolerance')
    .map((a) => ({
      id: isNonEmptyString(a.id) ? a.id : '',
      name: extractCodeDisplay(a.code, 'Unknown allergy'),
      category: Array.isArray(a.category) ? a.category.filter(isNonEmptyString).join(', ') : '',
      criticality: isNonEmptyString(a.criticality) ? a.criticality : 'unable-to-assess',
      status:
        isRecord(a.clinicalStatus) && Array.isArray(a.clinicalStatus.coding) && isRecord(a.clinicalStatus.coding[0])
          ? String(a.clinicalStatus.coding[0].code ?? '')
          : '',
    }))
    .sort((x, y) => (x.criticality === 'high' ? -1 : y.criticality === 'high' ? 1 : 0));
}

/**
 * 解析就醫事件 Bundle（TW Core Encounter），依開始日期由新到舊排序。
 */
export function parseEncounters(bundle: unknown): EncounterItem[] {
  return extractBundleResources(bundle, 'Encounter')
    .map((e) => {
      const period = isRecord(e.period) ? e.period : {};
      const typeText =
        Array.isArray(e.type) && isRecord(e.type[0]) ? extractCodeDisplay(e.type[0], '') : '';
      const classDisplay = isRecord(e.class) && isNonEmptyString(e.class.display) ? e.class.display : '';
      return {
        id: isNonEmptyString(e.id) ? e.id : '',
        type: typeText || classDisplay || 'Encounter',
        status: isNonEmptyString(e.status) ? e.status : '',
        start: isNonEmptyString(period.start) ? period.start.slice(0, 10) : '',
        end: isNonEmptyString(period.end) ? period.end.slice(0, 10) : '',
      };
    })
    .sort((x, y) => y.start.localeCompare(x.start));
}

/**
 * 100% 合成測試病患資料集（僅供離線 Demo 與自動化測試使用，絕無真實病患個資）。
 */
export const SYNTHETIC_DEMO_DATA: PatientDashboardData = {
  patient: {
    id: 'synthetic-patient-001',
    displayName: 'Lin, Wei-Ting (Synthetic)',
    gender: 'female',
    birthDate: '1978-05-14',
    mrn: 'SYN-MRN-0001',
  },
  observations: [
    {
      id: 'syn-obs-hba1c',
      name: 'Hemoglobin A1c (HbA1c)',
      value: 7.8,
      unit: '%',
      referenceRange: '4.0 - 5.6 %',
      flag: 'high',
      date: '2026-11-28',
    },
    {
      id: 'syn-obs-potassium',
      name: 'Potassium [Serum/Plasma]',
      value: 3.1,
      unit: 'mmol/L',
      referenceRange: '3.5 - 5.1 mmol/L',
      flag: 'low',
      date: '2026-11-28',
    },
    {
      id: 'syn-obs-glucose',
      name: 'Fasting Glucose',
      value: 142,
      unit: 'mg/dL',
      referenceRange: '70 - 99 mg/dL',
      flag: 'high',
      date: '2026-11-28',
    },
    {
      id: 'syn-obs-creatinine',
      name: 'Creatinine [Serum/Plasma]',
      value: 0.85,
      unit: 'mg/dL',
      referenceRange: '0.60 - 1.20 mg/dL',
      flag: 'normal',
      date: '2026-11-28',
    },
    {
      id: 'syn-obs-egfr',
      name: 'Estimated Glomerular Filtration Rate (eGFR)',
      value: 88,
      unit: 'mL/min/1.73m2',
      referenceRange: '60 - 120 mL/min/1.73m2',
      flag: 'normal',
      date: '2026-11-28',
    },
    {
      id: 'syn-obs-cholesterol',
      name: 'Total Cholesterol',
      value: 178,
      unit: 'mg/dL',
      referenceRange: '100 - 199 mg/dL',
      flag: 'normal',
      date: '2026-11-28',
    },
  ],
  medications: [
    {
      id: 'syn-med-metformin',
      name: 'Metformin 500 mg Oral Tablet',
      status: 'active',
      dosage: '500 mg twice daily with meals',
    },
    {
      id: 'syn-med-lisinopril',
      name: 'Lisinopril 10 mg Oral Tablet',
      status: 'active',
      dosage: '10 mg once daily in the morning',
    },
    {
      id: 'syn-med-kcl',
      name: 'Potassium Chloride 20 mEq Extended Release Tablet',
      status: 'active',
      dosage: '20 mEq once daily with water',
    },
  ],
  conditions: [
    {
      id: 'syn-cond-t2dm',
      name: 'Type 2 diabetes mellitus (Synthetic)',
      status: 'active',
      recordedDate: '2021-03-10',
    },
    {
      id: 'syn-cond-htn',
      name: 'Essential hypertension (Synthetic)',
      status: 'active',
      recordedDate: '2022-07-22',
    },
    {
      id: 'syn-cond-hypokalemia',
      name: 'Mild hypokalemia (Synthetic)',
      status: 'active',
      recordedDate: '2026-11-28',
    },
  ],
  allergies: [
    {
      id: 'syn-alg-penicillin',
      name: 'Penicillin (Synthetic)',
      category: 'medication',
      criticality: 'high',
      status: 'active',
    },
    {
      id: 'syn-alg-peanut',
      name: 'Peanut (Synthetic)',
      category: 'food',
      criticality: 'low',
      status: 'active',
    },
  ],
  encounters: [
    {
      id: 'syn-enc-2026-11-28',
      type: '門診追蹤 (Synthetic)',
      status: 'finished',
      start: '2026-11-28',
      end: '2026-11-28',
    },
    {
      id: 'syn-enc-2026-08-15',
      type: '門診追蹤 (Synthetic)',
      status: 'finished',
      start: '2026-08-15',
      end: '2026-08-15',
    },
  ],
  source: 'synthetic-demo',
};
