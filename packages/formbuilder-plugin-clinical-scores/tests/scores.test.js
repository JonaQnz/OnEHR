const test = require('node:test');
const assert = require('node:assert/strict');
const { functions } = require('../dist/index.js').default;
const run = (name, params) => functions.find((item) => item.name === `clinical.${name}`).execute(params);

const calm = { respiratoryRate: 16, spo2Scale1: 97, airOrOxygen: 'Air', systolicBloodPressure: 120, pulse: 70, consciousness: 'Alert', temperature: 37 };
const news = (change) => run('calculateNews2', { ...calm, ...change });

test('NEWS2 follows the chart of the Royal College of Physicians, at every edge', () => {
  assert.equal(news({}), 0);
  const edges = {
    respiratoryRate: [[8, 3], [9, 1], [11, 1], [12, 0], [20, 0], [21, 2], [24, 2], [25, 3]],
    spo2Scale1: [[91, 3], [92, 2], [93, 2], [94, 1], [95, 1], [96, 0]],
    systolicBloodPressure: [[90, 3], [91, 2], [100, 2], [101, 1], [110, 1], [111, 0], [219, 0], [220, 3]],
    pulse: [[40, 3], [41, 1], [50, 1], [51, 0], [90, 0], [91, 1], [110, 1], [111, 2], [130, 2], [131, 3]],
    temperature: [[35, 3], [35.1, 1], [36, 1], [36.1, 0], [38, 0], [38.1, 1], [39, 1], [39.1, 2]],
    consciousness: [['Alert', 0], ['Confusion', 3], ['V', 3]],
  };
  for (const [key, steps] of Object.entries(edges)) for (const [value, points] of steps) assert.equal(news({ [key]: value }), points, `${key} ${value}`);
  for (const [value, points] of [[83, 3], [84, 2], [85, 2], [86, 1], [87, 1], [88, 0], [92, 0], [93, 0], [99, 0]]) assert.equal(news({ spo2Scale2: value }), points, `scale 2, air, ${value}`);
  for (const [value, points] of [[92, 0], [93, 1], [94, 1], [95, 2], [96, 2], [97, 3]]) assert.equal(news({ spo2Scale2: value, airOrOxygen: 'Oxygen' }), points + 2, `scale 2, oxygen, ${value}`);
});

test('a missing measurement never yields a score', () => {
  for (const key of Object.keys(calm)) assert.equal(news({ [key]: undefined }), null, key);
  assert.equal(news({ pulse: '' }), null);
  assert.equal(news({ pulse: 'hoch' }), null);
  assert.equal(run('calculateQsofa', { alteredMentation: true }), null);
  assert.equal(run('calculateGcs', { eyeResponse: 4, verbalResponse: 5 }), null);
  assert.equal(run('calculateGcs', { eyeResponse: 5, verbalResponse: 5, motorResponse: 6 }), null, 'outside the scale');
  assert.equal(run('calculateBarthel', { feeding: 10 }), null);
  assert.equal(run('calculateChads2Vasc', { sex: 'male' }), null);
  assert.equal(run('calculateEgfr', { creatinineMgDl: 1, ageYears: 50 }), null, 'without sex the formula is not defined');
  assert.equal(run('calculateBmi', { weightKg: 0, heightCm: 180 }), null);
});

test('SOFA counts all six organ systems', () => {
  const well = { pao2Fio2: 450, platelets: 200, bilirubin: 0.8, meanArterialPressure: 80, glasgowComaScale: 15, creatinine: 0.9 };
  const sofa = (change) => run('calculateSofa', { ...well, ...change });
  assert.equal(sofa({}), 0);
  const edges = {
    platelets: [[150, 0], [149, 1], [99, 2], [49, 3], [19, 4]],
    bilirubin: [[1.1, 0], [1.2, 1], [1.9, 1], [2, 2], [5.9, 2], [6, 3], [11.9, 3], [12, 4]],
    glasgowComaScale: [[14, 1], [13, 1], [12, 2], [10, 2], [9, 3], [6, 3], [5, 4], [3, 4]],
    creatinine: [[1.1, 0], [1.2, 1], [2, 2], [3.4, 2], [3.5, 3], [4.9, 3], [5, 4]],
    meanArterialPressure: [[70, 0], [69, 1]],
    dopamine: [[5, 2], [5.1, 3], [15, 3], [15.1, 4]],
    norepinephrine: [[0.1, 3], [0.11, 4]],
    dobutamine: [[1, 2]],
    urineOutputMlPerDay: [[500, 0], [499, 3], [199, 4]],
    pao2Fio2: [[400, 0], [399, 1], [299, 2], [199, 2], [99, 2]],
  };
  for (const [key, steps] of Object.entries(edges)) for (const [value, points] of steps) assert.equal(sofa({ [key]: value }), points, `${key} ${value}`);
  assert.equal(sofa({ pao2Fio2: 199, respiratorySupport: true }), 3);
  assert.equal(sofa({ pao2Fio2: 99, respiratorySupport: true }), 4);
  assert.equal(sofa({ bilirubin: undefined }), null);
});

test('the other scores and formulas', () => {
  assert.equal(run('calculateBmi', { weightKg: 80, heightCm: 180 }), 24.7);
  assert.equal(run('calculateBmi', { weightKg: '80,5', heightCm: '180' }), 24.8, 'numbers typed as text');
  assert.equal(run('calculateQsofa', { respiratoryRate: 22, systolicBloodPressure: 100, alteredMentation: true }), 3);
  assert.equal(run('calculateGcs', { eyeResponse: 4, verbalResponse: 5, motorResponse: 6 }), 15);
  assert.equal(run('calculateBarthel', { feeding: '10', bathing: 5, grooming: 5, dressing: 10, bowels: 10, bladder: 10, toiletUse: 10, transfers: 15, mobility: 15, stairs: 10 }), 100);
  assert.equal(run('calculateChads2Vasc', { age: 75, sex: 'weiblich', strokeTiaThromboembolism: true, hypertension: true }), 6);
  assert.equal(run('calculateChads2Va', { age: 75, strokeTiaThromboembolism: true, hypertension: true }), 5);
  assert.equal(run('calculateHasBled', { hypertension: true, alcohol: true, drugs: false }), 2);
  assert.equal(run('calculateCrb65', { confusion: true, respiratoryRate: 30, systolicBloodPressure: 95, diastolicBloodPressure: 60, age: 65 }), 4);
  assert.equal(run('calculateCockcroftGault', { ageYears: 60, weightKg: 72, creatinineMgDl: 1, sex: 'male' }), 80);
  assert.equal(run('calculateCockcroftGault', { ageYears: 60, weightKg: 72, creatinineMgDl: 1, sex: 'female' }), 68);
  // At creatinine = kappa both power terms are 1, so the formula is checked by hand.
  assert.equal(run('calculateEgfr', { creatinineMgDl: 0.9, ageYears: 50, sex: 'male' }), Math.round(141 * 0.993 ** 50));
  assert.equal(run('calculateEgfr2021', { creatinineMgDl: 0.7, ageYears: 50, sex: 'female' }), Math.round(142 * 0.9938 ** 50 * 1.012));
  assert.equal(run('calculateEgfr2021', { creatinineMgDl: 1.8, ageYears: 50, sex: 'male' }), Math.round(142 * 2 ** -1.2 * 0.9938 ** 50));
});
