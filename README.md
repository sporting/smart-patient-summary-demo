# SMART on FHIR 病人摘要卡（TW Core 對齊 Demo）

SMART on FHIR v2 (R4) 病人摘要卡，技術基線為台灣 TW Core IG v1.0.0。
僅供合成資料測試，非臨床診斷用途。

**線上 Demo**：https://sporting.github.io/smart-patient-summary-demo/

## 功能

- Standalone Launch 與 EHR Launch（PKCE S256、state CSRF 防護）
- 病人摘要：基本資料、診斷、過敏（high criticality 警示）、檢驗異常徽章與篩選、用藥、近期就醫
- 一鍵合成 Demo（TW Core profiles 合成病人）
- 解析防呆：血壓 LOINC 8480-6/8462-4 排序、數值 ≤2 位小數、日期 YYYY-MM-DD

## 本機執行

```bash
npm install
npm run dev
npm test
```

## 驗證

- Hidden acceptance suite 10/10、單元測試 33/33
- @live SMART sandbox：standalone 與 EHR launch 皆完成 token 交換與 Patient 抓取
- 完整證據鏈見 Opusverta repo `workspace/p01-patient-summary/VERIFICATION.md`

## 授權

MIT
