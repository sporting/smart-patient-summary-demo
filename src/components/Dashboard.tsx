import { useState } from 'react';
import type {
  AllergyItem,
  ConditionItem,
  EncounterItem,
  LabObservation,
  MedicationItem,
  ObservationFlag,
  PatientDashboardData,
} from '../contracts/types';

export interface DashboardProps {
  data: PatientDashboardData;
  onReset?: () => void;
}

const FLAG_META: Record<ObservationFlag, { label: string; badgeClass: string; rowClass: string }> = {
  high: {
    label: '偏高 High',
    badgeClass: 'badge badge-high',
    rowClass: 'lab-row-high',
  },
  low: {
    label: '偏低 Low',
    badgeClass: 'badge badge-low',
    rowClass: 'lab-row-low',
  },
  normal: {
    label: '正常 Normal',
    badgeClass: 'badge badge-normal',
    rowClass: '',
  },
  unknown: {
    label: '未判定 Unknown',
    badgeClass: 'badge badge-unknown',
    rowClass: '',
  },
};

function isAbnormalFlag(flag: ObservationFlag): boolean {
  return flag === 'high' || flag === 'low';
}

function formatLabValue(obs: LabObservation): string {
  if (obs.unit) {
    return `${obs.value} ${obs.unit}`;
  }
  return String(obs.value);
}

function getStatusBadgeClass(status: string): string {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'active') {
    return 'badge badge-normal';
  }
  return 'badge badge-unknown';
}

/**
 * 病患摘要與檢驗看板元件：
 * - 顯示病患基本資料標題卡、資料來源標記
 * - 顯示檢驗與生命徵象列表，含 high / low 異常高對比徽章與「僅顯示異常」切換
 * - 顯示用藥紀錄（MedicationRequest）與診斷紀錄（Condition）
 */
export function Dashboard({ data, onReset }: DashboardProps) {
  const [abnormalOnly, setAbnormalOnly] = useState(false);

  const { patient, observations, medications, conditions, allergies, encounters, source } = data;
  const highAllergies = allergies.filter((a) => a.criticality === 'high');
  const abnormalObservations = observations.filter((obs) => isAbnormalFlag(obs.flag));
  const visibleObservations = abnormalOnly ? abnormalObservations : observations;

  const sourceBadgeLabel =
    source === 'synthetic-demo'
      ? '合成測試資料 Demo (Synthetic Demo)'
      : 'SMART Sandbox 即時連線 (SMART Live)';

  return (
    <div className="stack-lg" data-testid="patient-dashboard">
      {/* 病患標題摘要卡 */}
      <section className="card patient-header-card" aria-labelledby="patient-summary-heading">
        <div className="patient-header-top">
          <div>
            <h2 id="patient-summary-heading" className="patient-name">
              {patient.displayName}
            </h2>
            <p className="app-subtitle">病患基本資料摘要 (Patient Summary)</p>
          </div>
          <div className="filter-controls">
            <span
              className={source === 'synthetic-demo' ? 'badge badge-low' : 'badge badge-normal'}
              data-testid="data-source-badge"
            >
              {sourceBadgeLabel}
            </span>
            {onReset && (
              <button type="button" className="btn" onClick={onReset}>
                返回啟動頁 (Back)
              </button>
            )}
          </div>
        </div>

        <dl className="patient-meta-grid">
          <div className="patient-meta-item">
            <dt className="patient-meta-label">病歷號 (MRN)</dt>
            <dd className="patient-meta-value">{patient.mrn}</dd>
          </div>
          <div className="patient-meta-item">
            <dt className="patient-meta-label">性別 (Gender)</dt>
            <dd className="patient-meta-value">{patient.gender}</dd>
          </div>
          <div className="patient-meta-item">
            <dt className="patient-meta-label">出生日期 (Birth Date)</dt>
            <dd className="patient-meta-value">{patient.birthDate}</dd>
          </div>
          <div className="patient-meta-item">
            <dt className="patient-meta-label">病患識別碼 (Patient ID)</dt>
            <dd className="patient-meta-value">{patient.id}</dd>
          </div>
        </dl>
      </section>

      {/* 摘要指標列 */}
      <section className="kpi-strip" aria-label="病患資料統計摘要">
        <div className="kpi-card">
          <div className="kpi-label">檢驗與生命徵象總數</div>
          <div className="kpi-value">{observations.length}</div>
        </div>
        <div className={abnormalObservations.length > 0 ? 'kpi-card kpi-card-alert' : 'kpi-card'}>
          <div className="kpi-label">異常檢驗項目 (High / Low)</div>
          <div className="kpi-value" data-testid="abnormal-count">
            {abnormalObservations.length}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">用藥紀錄 (Medications)</div>
          <div className="kpi-value">{medications.length}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">診斷紀錄 (Conditions)</div>
          <div className="kpi-value">{conditions.length}</div>
        </div>
      </section>

      {/* 主要看板內容格線 */}
      <div className="dashboard-grid">
        {/* 檢驗與生命徵象區塊 */}
        <section className="card col-span-12" aria-labelledby="labs-section-heading">
          <div className="section-header-row">
            <div>
              <h3 id="labs-section-heading" className="section-title">
                檢驗與生命徵象 (Lab Observations)
              </h3>
              <p className="form-hint">
                依據 FHIR referenceRange 自動標示偏高 (High) 與偏低 (Low) 項目
              </p>
            </div>
            <div className="filter-controls">
              <span className="filter-count" data-testid="lab-visible-count">
                顯示 {visibleObservations.length} / {observations.length} 筆
              </span>
              <button
                type="button"
                className={abnormalOnly ? 'btn btn-toggle-active' : 'btn btn-secondary'}
                aria-pressed={abnormalOnly}
                data-testid="abnormal-filter-toggle"
                onClick={() => setAbnormalOnly((prev) => !prev)}
              >
                {abnormalOnly
                  ? `僅顯示異常項目 (Abnormal Only: ON · ${abnormalObservations.length})`
                  : `僅顯示異常項目 (Abnormal Only · ${abnormalObservations.length})`}
              </button>
            </div>
          </div>

          {visibleObservations.length === 0 ? (
            <div className="empty-state" data-testid="labs-empty-state">
              <p>
                {abnormalOnly
                  ? '目前沒有偏高或偏低的異常檢驗項目 (No abnormal observations found)。'
                  : '目前尚無檢驗與生命徵象資料 (No observations found)。'}
              </p>
              {abnormalOnly && observations.length > 0 && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => setAbnormalOnly(false)}
                >
                  顯示全部檢驗項目 (Show All)
                </button>
              )}
            </div>
          ) : (
            <div className="table-wrapper">
              <table className="lab-table">
                <thead>
                  <tr>
                    <th scope="col">檢驗項目 (Test)</th>
                    <th scope="col">數值 (Value)</th>
                    <th scope="col">參考區間 (Reference Range)</th>
                    <th scope="col">狀態 (Flag)</th>
                    <th scope="col">日期 (Date)</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleObservations.map((obs) => {
                    const meta = FLAG_META[obs.flag];
                    return (
                      <tr key={obs.id} className={meta.rowClass} data-flag={obs.flag}>
                        <td data-label="檢驗項目">{obs.name}</td>
                        <td data-label="數值" className="lab-value-cell">
                          {formatLabValue(obs)}
                        </td>
                        <td data-label="參考區間">{obs.referenceRange}</td>
                        <td data-label="狀態">
                          <span className={meta.badgeClass}>{meta.label}</span>
                        </td>
                        <td data-label="日期">{obs.date}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 用藥紀錄區塊 */}
        <section className="card col-span-6" aria-labelledby="medications-section-heading">
          <h3 id="medications-section-heading" className="section-title">
            用藥紀錄 (Medications)
          </h3>
          {medications.length === 0 ? (
            <div className="empty-state">無用藥紀錄 (No medications recorded)</div>
          ) : (
            <ul className="resource-list">
              {medications.map((med: MedicationItem) => (
                <li key={med.id} className="resource-item">
                  <div className="resource-item-header">
                    <h4 className="resource-item-title">{med.name}</h4>
                    <span className={getStatusBadgeClass(med.status)}>{med.status}</span>
                  </div>
                  <p className="resource-item-meta">劑量說明：{med.dosage}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 診斷與健康狀況區塊 */}
        <section className="card col-span-6" aria-labelledby="conditions-section-heading">
          <h3 id="conditions-section-heading" className="section-title">
            診斷與健康狀況 (Conditions)
          </h3>
          {conditions.length === 0 ? (
            <div className="empty-state">無診斷紀錄 (No conditions recorded)</div>
          ) : (
            <ul className="resource-list">
              {conditions.map((cond: ConditionItem) => (
                <li key={cond.id} className="resource-item">
                  <div className="resource-item-header">
                    <h4 className="resource-item-title">{cond.name}</h4>
                    <span className={getStatusBadgeClass(cond.status)}>{cond.status}</span>
                  </div>
                  <p className="resource-item-meta">紀錄日期：{cond.recordedDate}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 過敏與不耐症區塊 */}
        <section className="card col-span-6" aria-labelledby="allergies-section-heading">
          <h3 id="allergies-section-heading" className="section-title">
            過敏與不耐症 (Allergies)
          </h3>
          {highAllergies.length > 0 && (
            <div className="empty-state" role="alert">
              ⚠ 高危過敏：{highAllergies.map((a) => a.name).join('、')}
            </div>
          )}
          {allergies.length === 0 ? (
            <div className="empty-state">無過敏紀錄 (No allergies recorded)</div>
          ) : (
            <ul className="resource-list">
              {allergies.map((alg: AllergyItem) => (
                <li key={alg.id} className="resource-item">
                  <div className="resource-item-header">
                    <h4 className="resource-item-title">{alg.name}</h4>
                    <span className={alg.criticality === 'high' ? 'badge badge-high' : 'badge badge-unknown'}>
                      {alg.criticality}
                    </span>
                  </div>
                  <p className="resource-item-meta">類別：{alg.category || '—'}｜狀態：{alg.status || '—'}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 就醫事件區塊 */}
        <section className="card col-span-6" aria-labelledby="encounters-section-heading">
          <h3 id="encounters-section-heading" className="section-title">
            近期就醫 (Encounters)
          </h3>
          {encounters.length === 0 ? (
            <div className="empty-state">無就醫紀錄 (No encounters recorded)</div>
          ) : (
            <ul className="resource-list">
              {encounters.map((enc: EncounterItem) => (
                <li key={enc.id} className="resource-item">
                  <div className="resource-item-header">
                    <h4 className="resource-item-title">{enc.type}</h4>
                    <span className={getStatusBadgeClass(enc.status)}>{enc.status}</span>
                  </div>
                  <p className="resource-item-meta">{enc.start}{enc.end && enc.end !== enc.start ? ` – ${enc.end}` : ''}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

export default Dashboard;
