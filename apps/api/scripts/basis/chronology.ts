import { defineFormScript } from "@formbuilder/runtime";

export default defineFormScript(({ form }) => {
  form.field("ende").validate(end => {
    const start = form.field("beginn").value;
    if (!start || !end) return null;
    return Date.parse(end) < Date.parse(start) ? "Das Ende liegt vor dem Beginn. Bitte beide Zeitangaben prüfen." : null;
  });
});
