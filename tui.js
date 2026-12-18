// @bun
// packages/opencode2/src/metadata.ts
var METADATA = { source: "omh" };

// packages/opencode2/src/tui.ts
var tui_default = {
  id: "omh",
  setup: ({ data }) => data.on("form.created", (event) => {
    showForm(data, event).catch(() => {});
  })
};
async function showForm(data, { location, data: { form } }) {
  if (location || form.metadata?.source !== METADATA.source)
    return;
  data.session.form.invalidate(form.sessionID);
  await data.session.form.sync(form.sessionID);
}
export {
  tui_default as default
};
