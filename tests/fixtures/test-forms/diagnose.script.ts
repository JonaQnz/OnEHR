import { defineFormScript } from "@formbuilder/runtime";

export default defineFormScript(({ form }) => {
  // Reads the codes attached to a coded text field.
  form.field("diagnose").onChange(({ value }) => {
    const codes = (typeof value === "string" ? [] : value?.mappings || []).map((mapping) => mapping.code).filter(Boolean);
    form.field("kommentar").setValue(codes.length ? `Kodiert: ${codes.join(", ")}` : null);
    if (codes.length && !form.field("sicherheit").value) form.field("sicherheit").setValue("at0076");
  });
});
