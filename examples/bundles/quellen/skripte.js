/**
 * Form scripts of the basic packages. Each function gets the ids of the fields
 * a section really has, because a script may only name existing fields.
 */
const wrap = (body, args = 'form, ui, events, functions') => `import { defineFormScript } from "@formbuilder/runtime";

export default defineFormScript(({ ${args} }) => {
${body.trim().split('\n').map((line) => (line ? '  ' + line : line)).join('\n')}
});
`;

const NUMBER = `
// Zahl aus einem Feld, egal ob mit Einheit, in Prozent oder ohne. Leer ergibt null.
const zahl = (wert: any): number | null => {
  const roh = wert && typeof wert === "object" ? wert.magnitude ?? wert.numerator : wert;
  if (roh === null || roh === undefined || roh === "") return null;
  const ergebnis = Number(roh);
  return Number.isFinite(ergebnis) ? ergebnis : null;
};`;

function vitalzeichen(ids, times) {
  const has = (...wanted) => wanted.every((id) => ids.includes(id));
  const measured = ids.filter((id) => Object.values(times).flat().includes(id) && !['bmi', 'news2', 'skala2', 'notiz'].includes(id));
  const parts = [NUMBER, `
const leer = (wert: any): boolean => wert === null || wert === undefined || wert === "" || (typeof wert === "object" && zahl(wert) === null);
`];
  // The event time follows the one the user enters, but only where there is a value.
  parts.push('// openEHR speichert die Zeit an jeder Messung. Eingetragen wird sie nur einmal.');
  for (const [entry, sources] of Object.entries(times)) {
    const own = sources.filter((id) => ids.includes(id));
    if (!own.length) continue;
    parts.push(`form.computed("zeit_${entry}", {
  dependsOn: ["zeit", ${own.map((id) => `"${id}"`).join(', ')}],
  calculate: ({ zeit, ...werte }) => (Object.values(werte).some((wert) => !leer(wert)) ? zeit || null : null),
});`);
  }
  if (has('bmi')) parts.push(`
form.computed("bmi", {
  dependsOn: ["gewicht", "groesse"],
  calculate: ({ gewicht, groesse }) => {
    const bmi = functions.clinical.calculateBmi({ weightKg: zahl(gewicht), heightCm: zahl(groesse) });
    return typeof bmi === "number" ? { magnitude: bmi, unit: "kg/m2" } : null;
  },
});`);
  if (has('news2')) parts.push(`
const BEWUSSTSEIN: Record<string, string> = { at0005: "Alert", at0006: "C", at0007: "V", at0008: "P", at0009: "U" };
const luft = (wert: any): string => (wert === true || wert === "true" ? "Air" : wert === false || wert === "false" ? "Oxygen" : "");
const news2 = (w: any): number | null => {
  const saettigung = zahl(w.spo2);
  const punkte = functions.clinical.calculateNews2({
    respiratoryRate: zahl(w.af),
    ...(w.skala2 === true ? { spo2Scale2: saettigung } : { spo2Scale1: saettigung }),
    airOrOxygen: luft(w.raumluft),
    systolicBloodPressure: zahl(w.rr_sys),
    pulse: zahl(w.puls),
    consciousness: BEWUSSTSEIN[w.bewusstsein] || "",
    temperature: zahl(w.temp),
  });
  return typeof punkte === "number" ? punkte : null;
};
const NEWS2_FELDER = ["af", "spo2", "raumluft", "rr_sys", "puls", "bewusstsein", "temp"] as const;
const ALLE_FELDER = [...NEWS2_FELDER, "skala2"] as const;
form.computed("news2", { dependsOn: [...ALLE_FELDER], calculate: (werte) => news2(werte) });

// Ein einzelner Wert mit 3 Punkten ist auch bei niedriger Summe ein Warnzeichen.
const UNAUFFAELLIG = { af: 16, spo2: 98, raumluft: true, rr_sys: 120, puls: 70, bewusstsein: "at0005", temp: 37 };
const NAMEN: Record<string, string> = { af: "Atemfrequenz", spo2: "Sauerstoffsättigung", raumluft: "Atemluft", rr_sys: "Systolisch", puls: "Pulsfrequenz", bewusstsein: "Bewusstseinslage", temp: "Temperatur" };
const hinweis = () => {
  const werte: any = Object.fromEntries(ALLE_FELDER.map((id) => [id, form.field(id).value]));
  const fehlt = NEWS2_FELDER.filter((id) => leer(werte[id]));
  if (fehlt.length === NEWS2_FELDER.length) return "Ab 16 Jahren, nicht in der Schwangerschaft.";
  if (fehlt.length) return "Für NEWS2 fehlt noch: " + fehlt.map((id) => NAMEN[id]).join(", ") + ".";
  const einzeln = NEWS2_FELDER.filter((id) => id !== "raumluft").filter((id) => {
    const probe: any = { ...UNAUFFAELLIG, [id]: werte[id] };
    if (id !== "spo2" || werte.skala2 !== true) return news2(probe) === 3;
    // Skala 2 bewertet auch hohe Werte, aber nur unter Sauerstoff. Dessen 2 Punkte zählen hier nicht mit.
    const gabe = luft(werte.raumluft) === "Oxygen";
    return news2({ ...probe, skala2: true, raumluft: werte.raumluft }) === (gabe ? 5 : 3);
  });
  return einzeln.length ? "3 Punkte in einem einzelnen Wert: " + einzeln.map((id) => NAMEN[id]).join(", ") + "." : "Kein einzelner Wert mit 3 Punkten.";
};
const zeigeHinweis = () => ui.field("news2").setHelpText(hinweis());
ALLE_FELDER.forEach((id) => form.field(id).onChange(zeigeHinweis));`);
  if (has('o2_fluss')) parts.push(`
const sauerstoff = () => {
  const gabe: any = form.field("raumluft").value;
  ui.field("o2_fluss").setVisible(gabe === false || gabe === "false");
};
form.field("raumluft").onChange(({ value }: { value: any }) => {
  sauerstoff();
  if (value !== false && value !== "false") form.field("o2_fluss").clear();
});`);
  if (has('rr_sys', 'rr_dia')) parts.push(`
form.field("rr_dia").validate((wert) => {
  const systolisch = zahl(form.field("rr_sys").value);
  const diastolisch = zahl(wert);
  return systolisch !== null && diastolisch !== null && diastolisch >= systolisch ? "Der diastolische Wert muss unter dem systolischen liegen." : null;
});`);
  if (measured.length > 1) parts.push(`
form.field("zeit").validate(() => (([${measured.map((id) => `"${id}"`).join(', ')}] as const).every((id) => leer(form.field(id).value))
  ? "Bitte mindestens einen Messwert eintragen." : null));`);
  parts.push(`
events.onInit(() => {
${[has('bmi') && '  ui.field("bmi").setReadonly(true);', has('news2') && '  ui.field("news2").setReadonly(true);\n  zeigeHinweis();', has('o2_fluss') && '  sauerstoff();'].filter(Boolean).join('\n') || '  // Nichts vorzubereiten.'}
});`);
  return wrap(parts.join('\n'));
}

function schmerz(ids) {
  if (!ids.includes('massnahme')) return undefined;
  return wrap(`
const FOLGE = ["massnahme_text", "kontrolle", "danach", "nebenwirkung"] as const;
const zeigen = (massnahme: any) => {
  const offen = Boolean(massnahme) && massnahme !== "at1900";
  FOLGE.forEach((id) => ui.field(id).setVisible(offen));
  return offen;
};
form.field("massnahme").onChange(({ value }) => {
  if (!zeigen(value)) FOLGE.forEach((id) => form.field(id).clear());
});
form.field("kontrolle").validate((ende) => {
  const beginn = form.field("zeit").value;
  return beginn && ende && Date.parse(ende) < Date.parse(beginn) ? "Die Kontrolle liegt vor der Erfassung. Bitte beide Zeiten prüfen." : null;
});

// Hinweis, sobald ein Wert über dem liegt, was die Person selbst als erträglich angibt.
const gefuellt = (wert: any): boolean => wert !== null && wert !== undefined && wert !== "";
const vergleich = () => {
  const grenze = form.field("akzeptabel").value;
  const werte = [form.field("ruhe").value, form.field("belastung").value].filter(gefuellt).map(Number);
  ui.field("akzeptabel").setHelpText(gefuellt(grenze) && werte.some((wert) => wert > Number(grenze)) ? "Der Schmerz liegt über der akzeptablen Stärke." : "Was ist für die Person selbst erträglich?");
};
(["ruhe", "belastung", "akzeptabel"] as const).forEach((id) => form.field(id).onChange(vergleich));
events.onInit(() => {
  zeigen(form.field("massnahme").value);
  vergleich();
});`, 'form, ui, events');
}

function barthel() {
  return wrap(`
// Die letzten beiden Ziffern eines Codes sind seine Punkte: at1205 sind 5 Punkte.
const punkte = (code: any): number | null => (typeof code === "string" && /^at\\d{4}$/.test(code) ? Number(code.slice(-2)) : null);
const BEREICHE = ["essen", "transfer", "waschen", "toilette", "baden", "gehen", "treppe", "ankleiden", "stuhl", "harn"] as const;

// Einteilung wie in der ICD-10-GM unter U50.
const einteilung = (summe: number): string => (summe === 100 ? "Keine oder geringe" : summe >= 80 ? "Leichte" : summe >= 60 ? "Mittlere"
  : summe >= 40 ? "Mittelschwere" : summe >= 20 ? "Schwere" : "Sehr schwere") + " motorische Funktionseinschränkung (Einteilung nach ICD-10-GM U50).";
const zeigen = (summe: any) => {
  const offen = BEREICHE.filter((id) => punkte(form.field(id).value) === null).length;
  ui.field("summe").setHelpText(typeof summe === "number" ? einteilung(summe) : offen ? "Noch offen: " + offen + " von 10 Bereichen." : "");
};

form.computed("summe", {
  dependsOn: [...BEREICHE],
  calculate: (w) => {
    const summe = functions.clinical.calculateBarthel({
      feeding: punkte(w.essen), transfers: punkte(w.transfer), grooming: punkte(w.waschen), toiletUse: punkte(w.toilette), bathing: punkte(w.baden),
      mobility: punkte(w.gehen), stairs: punkte(w.treppe), dressing: punkte(w.ankleiden), bowels: punkte(w.stuhl), bladder: punkte(w.harn),
    });
    zeigen(summe);
    return typeof summe === "number" ? summe : null;
  },
});
events.onInit(() => {
  ui.field("summe").setReadonly(true);
  zeigen(form.field("summe").value);
});`);
}

function genuss() {
  return wrap(`
const gefuellt = (wert: any): boolean => wert !== null && wert !== undefined && wert !== "";
form.computed("packungsjahre", {
  dependsOn: ["zigaretten", "raucherjahre"],
  calculate: ({ zigaretten, raucherjahre }) => {
    const jahre = raucherjahre?.magnitude;
    if (!gefuellt(zigaretten) || !gefuellt(jahre)) return null;
    return { magnitude: Math.round((Number(zigaretten) / 20) * Number(jahre) * 10) / 10, unit: "1" };
  },
});
const MENGE = ["zigaretten", "raucherjahre", "packungsjahre"] as const;
const zeigen = (rauchen: any) => {
  const raucht = rauchen === "at0301" || rauchen === "at0302";
  MENGE.forEach((id) => ui.field(id).setVisible(raucht));
  ui.field("rauchfrei").setVisible(rauchen === "at0301");
  return raucht;
};
form.field("rauchen").onChange(({ value }) => {
  if (!zeigen(value)) MENGE.forEach((id) => form.field(id).clear());
  if (value !== "at0301") form.field("rauchfrei").clear();
});
const trinkt = (alkohol: any) => Boolean(alkohol) && !["at0800", "at0806"].includes(alkohol);
form.field("alkohol").onChange(({ value }) => {
  ui.field("alkoholmenge").setVisible(trinkt(value));
  if (!trinkt(value)) form.field("alkoholmenge").clear();
});
events.onInit(() => {
  ui.field("packungsjahre").setReadonly(true);
  zeigen(form.field("rauchen").value);
  ui.field("alkoholmenge").setVisible(trinkt(form.field("alkohol").value));
});`, 'form, ui, events');
}

module.exports = { vitalzeichen, schmerz, barthel, genuss };
