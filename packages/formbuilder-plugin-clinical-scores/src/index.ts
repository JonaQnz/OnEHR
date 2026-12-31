import type { FunctionPackageDefinition } from 'plugin-api';

/**
 * Two rules hold for every function here:
 * - A missing or unusable measurement gives null, never a score. A score that
 *   silently counts a missing value as normal looks like an all-clear.
 * - A yes/no criterion that is not ticked counts as "no".
 */
type Params = Record<string, unknown>;
/** Marks a text for translation, see scripts/locales.mjs. Written out here because form scripts load this file in a worker of their own. */
const msg = (text: string): string => text;

function num(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Number(value.trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : undefined;
}
const yes = (value: unknown): boolean => value === true || (typeof value === 'string' && /^(true|ja|yes|1)$/i.test(value.trim())) || value === 1;
const count = (params: Params, keys: string[]): number => keys.filter((key) => yes(params[key])).length;
function sexOf(value: unknown): 'female' | 'male' | undefined {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['female', 'f', 'w', 'weiblich'].includes(text)) return 'female';
  return ['male', 'm', 'männlich'].includes(text) ? 'male' : undefined;
}
/** Points of the first step whose upper limit (inclusive) the value does not exceed. */
function upTo(value: number, steps: [limit: number, points: number][]): number {
  return steps.find(([limit]) => value <= limit)![1];
}
/** Points of the first step whose limit the value stays below. */
function below(value: number, steps: [limit: number, points: number][]): number {
  return steps.find(([limit]) => value < limit)![1];
}
/** Sum of items that each allow a range; null if one is missing or outside it. */
function sum(params: Params, ranges: Record<string, [min: number, max: number]>): number | null {
  let total = 0;
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const value = num(params[key]);
    if (value === undefined || value < min || value > max) return null;
    total += value;
  }
  return total;
}
const REST = Infinity;

function spo2Points(params: Params, oxygen: boolean): number | null {
  const second = num(params.spo2Scale2);
  if (second !== undefined) {
    if (second <= 92) return upTo(second, [[83, 3], [85, 2], [87, 1], [92, 0]]);
    return oxygen ? upTo(second, [[94, 1], [96, 2], [REST, 3]]) : 0;
  }
  const first = num(params.spo2Scale1);
  return first === undefined ? null : upTo(first, [[91, 3], [93, 2], [95, 1], [REST, 0]]);
}

function cardiovascularPoints(params: Params, map: number): number {
  const dopamine = num(params.dopamine) ?? 0;
  const catecholamine = Math.max(num(params.epinephrine) ?? 0, num(params.norepinephrine) ?? 0);
  if (dopamine > 15 || catecholamine > 0.1) return 4;
  if (dopamine > 5 || catecholamine > 0) return 3;
  if (dopamine > 0 || (num(params.dobutamine) ?? 0) > 0) return 2;
  return map < 70 ? 1 : 0;
}

const chadsVa = (params: Params, age: number): number =>
  count(params, ['congestiveHeartFailure', 'hypertension', 'diabetesMellitus', 'vascularDisease'])
  + (yes(params.strokeTiaThromboembolism) ? 2 : 0) + (age >= 75 ? 2 : age >= 65 ? 1 : 0);

const CHADS_PARAMETERS = {
  age: 'number', congestiveHeartFailure: 'boolean', hypertension: 'boolean', strokeTiaThromboembolism: 'boolean',
  vascularDisease: 'boolean', diabetesMellitus: 'boolean',
};

const pkg: FunctionPackageDefinition = {
  id: 'clinical-scores',
  version: '1.1.0',
  functions: [
    {
      name: 'clinical.calculateBmi',
      description: msg('Body-Mass-Index aus Gewicht (kg) und Größe (cm), auf eine Stelle gerundet.'),
      parameters: { weightKg: 'number', heightCm: 'number' },
      returns: 'number | null',
      execute: (params: Params) => {
        const weight = num(params.weightKg); const height = num(params.heightCm);
        if (!weight || !height || weight < 0 || height < 0) return null;
        return Math.round((weight / Math.pow(height / 100, 2)) * 10) / 10;
      },
    },
    {
      name: 'clinical.calculateNews2',
      description: msg('National Early Warning Score 2 (Royal College of Physicians, 2017). SpO₂-Skala 2 nur bei hyperkapnischem Atemversagen angeben; sie hat dann Vorrang. airOrOxygen: „Air“ oder „Oxygen“. consciousness: „Alert“, sonst C, V, P oder U.'),
      parameters: {
        respiratoryRate: 'number', 'spo2Scale1?': 'number', 'spo2Scale2?': 'number', airOrOxygen: 'string',
        systolicBloodPressure: 'number', pulse: 'number', consciousness: 'string', temperature: 'number',
      },
      returns: 'number | null',
      execute: (params: Params) => {
        const rate = num(params.respiratoryRate); const systolic = num(params.systolicBloodPressure);
        const pulse = num(params.pulse); const temperature = num(params.temperature);
        const air = typeof params.airOrOxygen === 'string' ? params.airOrOxygen.trim().toLowerCase() : '';
        const consciousness = typeof params.consciousness === 'string' ? params.consciousness.trim().toLowerCase() : '';
        if (rate === undefined || systolic === undefined || pulse === undefined || temperature === undefined || !air || !consciousness) return null;
        const oxygen = !['air', 'raumluft', 'luft'].includes(air);
        const saturation = spo2Points(params, oxygen);
        if (saturation === null) return null;
        return upTo(rate, [[8, 3], [11, 1], [20, 0], [24, 2], [REST, 3]])
          + saturation + (oxygen ? 2 : 0)
          + (systolic >= 220 ? 3 : upTo(systolic, [[90, 3], [100, 2], [110, 1], [REST, 0]]))
          + upTo(pulse, [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2], [REST, 3]])
          + (['alert', 'a', 'wach'].includes(consciousness) ? 0 : 3)
          + upTo(temperature, [[35, 3], [36, 1], [38, 0], [39, 1], [REST, 2]]);
      },
    },
    {
      name: 'clinical.calculateQsofa',
      description: msg('quick SOFA (Sepsis-3, 2016): Atemfrequenz ≥ 22, systolischer Blutdruck ≤ 100, verändertes Bewusstsein.'),
      parameters: { respiratoryRate: 'number', systolicBloodPressure: 'number', alteredMentation: 'boolean' },
      returns: 'number | null',
      execute: (params: Params) => {
        const rate = num(params.respiratoryRate); const systolic = num(params.systolicBloodPressure);
        if (rate === undefined || systolic === undefined) return null;
        return (rate >= 22 ? 1 : 0) + (systolic <= 100 ? 1 : 0) + (yes(params.alteredMentation) ? 1 : 0);
      },
    },
    {
      name: 'clinical.calculateSofa',
      description: msg('SOFA-Score (Vincent 1996), alle sechs Organsysteme. PaO₂/FiO₂ in mmHg, Thrombozyten in 10³/µl, Bilirubin und Kreatinin in mg/dl, MAP in mmHg, Katecholamine in µg/kg/min. 3 und 4 Punkte für die Atmung gibt es nur mit respiratorySupport.'),
      parameters: {
        pao2Fio2: 'number', 'respiratorySupport?': 'boolean', platelets: 'number', bilirubin: 'number', meanArterialPressure: 'number',
        'dopamine?': 'number', 'dobutamine?': 'number', 'epinephrine?': 'number', 'norepinephrine?': 'number',
        glasgowComaScale: 'number', creatinine: 'number', 'urineOutputMlPerDay?': 'number',
      },
      returns: 'number | null',
      execute: (params: Params) => {
        const oxygenation = num(params.pao2Fio2); const platelets = num(params.platelets); const bilirubin = num(params.bilirubin);
        const map = num(params.meanArterialPressure); const gcs = num(params.glasgowComaScale); const creatinine = num(params.creatinine);
        if (oxygenation === undefined || platelets === undefined || bilirubin === undefined || map === undefined || creatinine === undefined
          || gcs === undefined || gcs < 3 || gcs > 15) return null;
        const respiration = below(oxygenation, [[100, 4], [200, 3], [300, 2], [400, 1], [REST, 0]]);
        const urine = num(params.urineOutputMlPerDay);
        return (yes(params.respiratorySupport) ? respiration : Math.min(respiration, 2))
          + below(platelets, [[20, 4], [50, 3], [100, 2], [150, 1], [REST, 0]])
          + below(bilirubin, [[1.2, 0], [2, 1], [6, 2], [12, 3], [REST, 4]])
          + cardiovascularPoints(params, map)
          + below(gcs, [[6, 4], [10, 3], [13, 2], [15, 1], [REST, 0]])
          + Math.max(below(creatinine, [[1.2, 0], [2, 1], [3.5, 2], [5, 3], [REST, 4]]), urine === undefined ? 0 : urine < 200 ? 4 : urine < 500 ? 3 : 0);
      },
    },
    {
      name: 'clinical.calculateBarthel',
      description: msg('Barthel-Index, 0 bis 100 Punkte. Alle zehn Bereiche müssen angegeben sein.'),
      parameters: {
        feeding: 'number', bathing: 'number', grooming: 'number', dressing: 'number', bowels: 'number',
        bladder: 'number', toiletUse: 'number', transfers: 'number', mobility: 'number', stairs: 'number',
      },
      returns: 'number | null',
      execute: (params: Params) => sum(params, {
        feeding: [0, 10], bathing: [0, 5], grooming: [0, 5], dressing: [0, 10], bowels: [0, 10],
        bladder: [0, 10], toiletUse: [0, 10], transfers: [0, 15], mobility: [0, 15], stairs: [0, 10],
      }),
    },
    {
      name: 'clinical.calculateGcs',
      description: msg('Glasgow Coma Scale, 3 bis 15 Punkte: Augen 1–4, verbal 1–5, motorisch 1–6.'),
      parameters: { eyeResponse: 'number', verbalResponse: 'number', motorResponse: 'number' },
      returns: 'number | null',
      execute: (params: Params) => sum(params, { eyeResponse: [1, 4], verbalResponse: [1, 5], motorResponse: [1, 6] }),
    },
    {
      name: 'clinical.calculateChads2Vasc',
      description: msg('CHA₂DS₂-VASc, Schlaganfallrisiko bei Vorhofflimmern.'),
      parameters: { sex: 'string', ...CHADS_PARAMETERS },
      returns: 'number | null',
      execute: (params: Params) => {
        const age = num(params.age); const sex = sexOf(params.sex);
        return age === undefined || !sex ? null : chadsVa(params, age) + (sex === 'female' ? 1 : 0);
      },
    },
    {
      name: 'clinical.calculateChads2Va',
      description: msg('CHA₂DS₂-VA: wie CHA₂DS₂-VASc, aber ohne Geschlecht (ESC-Leitlinie 2024).'),
      parameters: CHADS_PARAMETERS,
      returns: 'number | null',
      execute: (params: Params) => { const age = num(params.age); return age === undefined ? null : chadsVa(params, age); },
    },
    {
      name: 'clinical.calculateHasBled',
      description: msg('HAS-BLED, Blutungsrisiko unter Antikoagulation. Neun Ja/Nein-Kriterien.'),
      parameters: {
        hypertension: 'boolean', abnormalRenal: 'boolean', abnormalLiver: 'boolean', stroke: 'boolean', bleeding: 'boolean',
        labileInr: 'boolean', elderly: 'boolean', drugs: 'boolean', alcohol: 'boolean',
      },
      returns: 'number',
      execute: (params: Params) => count(params, ['hypertension', 'abnormalRenal', 'abnormalLiver', 'stroke', 'bleeding', 'labileInr', 'elderly', 'drugs', 'alcohol']),
    },
    {
      name: 'clinical.calculateCrb65',
      description: msg('CRB-65, Schwere einer ambulant erworbenen Pneumonie: Verwirrtheit, Atemfrequenz ≥ 30, Blutdruck < 90 systolisch oder ≤ 60 diastolisch, Alter ≥ 65.'),
      parameters: { confusion: 'boolean', respiratoryRate: 'number', systolicBloodPressure: 'number', diastolicBloodPressure: 'number', age: 'number' },
      returns: 'number | null',
      execute: (params: Params) => {
        const rate = num(params.respiratoryRate); const systolic = num(params.systolicBloodPressure);
        const diastolic = num(params.diastolicBloodPressure); const age = num(params.age);
        if (rate === undefined || systolic === undefined || diastolic === undefined || age === undefined) return null;
        return (yes(params.confusion) ? 1 : 0) + (rate >= 30 ? 1 : 0) + (systolic < 90 || diastolic <= 60 ? 1 : 0) + (age >= 65 ? 1 : 0);
      },
    },
    {
      name: 'clinical.calculateCockcroftGault',
      description: msg('Kreatinin-Clearance nach Cockcroft-Gault in ml/min.'),
      parameters: { ageYears: 'number', weightKg: 'number', creatinineMgDl: 'number', sex: 'string' },
      returns: 'number | null',
      execute: (params: Params) => {
        const age = num(params.ageYears); const weight = num(params.weightKg); const creatinine = num(params.creatinineMgDl); const sex = sexOf(params.sex);
        if (!age || !weight || !creatinine || !sex || age < 0 || age >= 140 || weight < 0 || creatinine < 0) return null;
        return Math.round((((140 - age) * weight) / (72 * creatinine)) * (sex === 'female' ? 0.85 : 1) * 10) / 10;
      },
    },
    {
      name: 'clinical.calculateEgfr',
      description: msg('eGFR nach CKD-EPI 2009 in ml/min/1,73 m². Der Faktor für die Hautfarbe wird nur bei race = „black“ gerechnet; empfohlen ist er nicht mehr.'),
      parameters: { creatinineMgDl: 'number', ageYears: 'number', sex: 'string', 'race?': 'string' },
      returns: 'number | null',
      execute: (params: Params) => {
        const age = num(params.ageYears); const creatinine = num(params.creatinineMgDl); const sex = sexOf(params.sex);
        if (!age || !creatinine || !sex || age < 0 || creatinine < 0) return null;
        const ratio = creatinine / (sex === 'female' ? 0.7 : 0.9);
        return Math.round(141 * Math.pow(Math.min(ratio, 1), sex === 'female' ? -0.329 : -0.411) * Math.pow(Math.max(ratio, 1), -1.209)
          * Math.pow(0.993, age) * (sex === 'female' ? 1.018 : 1) * (params.race === 'black' ? 1.159 : 1));
      },
    },
    {
      name: 'clinical.calculateEgfr2021',
      description: msg('eGFR nach CKD-EPI 2021 (ohne Hautfarbe) in ml/min/1,73 m².'),
      parameters: { creatinineMgDl: 'number', ageYears: 'number', sex: 'string' },
      returns: 'number | null',
      execute: (params: Params) => {
        const age = num(params.ageYears); const creatinine = num(params.creatinineMgDl); const sex = sexOf(params.sex);
        if (!age || !creatinine || !sex || age < 0 || creatinine < 0) return null;
        const ratio = creatinine / (sex === 'female' ? 0.7 : 0.9);
        return Math.round(142 * Math.pow(Math.min(ratio, 1), sex === 'female' ? -0.241 : -0.302) * Math.pow(Math.max(ratio, 1), -1.2)
          * Math.pow(0.9938, age) * (sex === 'female' ? 1.012 : 1));
      },
    },
  ],
};

export default pkg;
