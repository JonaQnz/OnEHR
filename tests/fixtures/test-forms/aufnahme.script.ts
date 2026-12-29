import { defineFormScript } from "@formbuilder/runtime";

export default defineFormScript(({ form, ui, events }) => {
  // Shown to the user, never stored: the template has no place for it.
  form.computed("bmi", {
    dependsOn: ["gewicht", "groesse"],
    persist: false,
    calculate: ({ gewicht, groesse }) => {
      if (!gewicht?.magnitude || !groesse) return null;
      const kg = gewicht.unit === "[lb_av]" ? gewicht.magnitude * 0.45359237 : gewicht.magnitude;
      return Math.round((kg / (groesse / 100) ** 2) * 10) / 10;
    },
  });
  // A computed value that depends on a computed value, and is stored.
  form.computed("hinweis", {
    dependsOn: ["bmi"],
    calculate: ({ bmi }) => (bmi && bmi >= 30 ? `BMI ${bmi.toFixed(1).replace(".", ",")}: Adipositas` : null),
  });
  form.computed("operationen_anzahl", {
    dependsOn: ["operationen"],
    calculate: ({ operationen }) => (operationen || "").split("\n").filter((line) => line.trim()).length,
  });

  const byKind = (art: string | null | undefined) => {
    ui.field("schmerz").setVisible(art !== "at0006");
    ui.field("schmerz").setRequired(art === "at0005");
    if (art === "at0006") form.field("schmerz").clear();
  };
  events.onInit(() => {
    ui.field("bmi").setReadonly(true);
    ui.field("art").setOptions([{ value: "at0005", label: "Notfall" }, { value: "at0006", label: "Geplant" }]);
    byKind(form.field("art").value);
  });
  form.field("art").onChange(({ value }) => byKind(value));

  form.field("zeitpunkt").validate((value) => (
    value && Date.parse(value) > Date.now() ? "Der Aufnahmezeitpunkt liegt in der Zukunft." : null
  ));
  form.field("gewicht").validate((value) => (
    value && value.magnitude > 250 ? { message: "Ungewöhnlich hohes Gewicht, bitte prüfen.", severity: "warning" } : null
  ));
  form.field("seit").validate((value) => (
    value && Date.parse(value) > Date.now() ? "Der Beginn liegt in der Zukunft." : null
  ));

  events.beforeSubmit((event) => {
    if (!form.isValid()) event.cancel("Bitte die markierten Felder prüfen.");
  });
});
