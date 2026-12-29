import { defineFormScript } from "@formbuilder/runtime";

export default defineFormScript(({ form, ui, events }) => {
  form.computed("dauer", {
    dependsOn: ["beginn", "ende", "wach", "unterbrochen"],
    calculate: ({ beginn, ende, wach, unterbrochen }) => {
      if (!beginn || !ende || (unterbrochen && wach?.magnitude == null)) return null;
      const minuten = Math.round((Date.parse(ende) - Date.parse(beginn)) / 60000);
      const pause = unterbrochen ? (wach?.magnitude ?? 0) : 0;
      if (!(minuten > 0) || pause < 0 || pause >= minuten) return null;
      return { magnitude: minuten - pause, unit: "min" };
    },
  });
  const toggle = (show: boolean) => {
    ui.field("wach").setVisible(show);
    ui.field("wach").setRequired(show);
  };
  events.onInit(() => {
    ui.field("dauer").setReadonly(true);
    toggle(!!form.field("unterbrochen").value);
  });
  form.field("unterbrochen").onChange(({ value }) => {
    toggle(!!value);
    if (!value) form.field("wach").clear();
  });
  form.field("ende").validate(value => {
    const start = form.field("beginn").value;
    return start && value && Date.parse(value) <= Date.parse(start) ? "Das Aufwachen muss nach dem Einschlafen liegen." : null;
  });
  form.field("wach").validate(value => {
    const start = form.field("beginn").value;
    const end = form.field("ende").value;
    if (!form.field("unterbrochen").value || !start || !end || value?.magnitude == null) return null;
    return value.magnitude <= 0 || value.magnitude * 60000 >= Date.parse(end) - Date.parse(start)
      ? "Die Wachzeit muss positiv und kürzer als der gesamte Zeitraum sein." : null;
  });
});
