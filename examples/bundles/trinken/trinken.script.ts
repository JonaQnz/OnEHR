import { defineFormScript } from "@formbuilder/runtime";

export default defineFormScript(({ form, ui, events }) => {
  form.computed("gesamt", {
    dependsOn: ["portion", "anzahl"],
    calculate: ({ portion, anzahl }) => {
      if (!portion?.magnitude || !anzahl || anzahl < 1 || !Number.isInteger(anzahl)) return null;
      return { magnitude: Math.round(portion.magnitude * anzahl * 100) / 100, unit: "mL" };
    },
  });
  const note = (show: boolean) => {
    ui.field("notiz").setVisible(show);
    ui.field("notiz").setRequired(show);
  };
  events.onInit(() => {
    ui.field("gesamt").setReadonly(true);
    note(!!form.field("besonderheit").value);
  });
  form.field("besonderheit").onChange(({ value }) => {
    note(!!value);
    if (!value) form.field("notiz").clear();
  });
  form.field("anzahl").validate(value => value != null && (!Number.isInteger(value) || value < 1)
    ? "Bitte mindestens eine ganze Portion angeben." : null);
  form.field("portion").validate(value => value?.magnitude != null && (value.magnitude <= 0 || value.magnitude > 2000)
    ? "Eine Portion muss größer als 0 und höchstens 2000 mL sein." : null);
});
