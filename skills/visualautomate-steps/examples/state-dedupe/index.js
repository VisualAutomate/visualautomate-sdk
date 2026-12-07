/** @type {PluginModule} */
module.exports = {
  execute: async (input, config, context) => {
    const id = input.id;
    if (id === undefined || id === null) {
      return { output: "error", data: { reason: "input.id is missing" } };
    }

    const prefix = config.key || "seen";
    // Checked and stored in one step, so two runs that see the same id at the
    // same moment cannot both get through. A get followed by a set could.
    // Forgotten after 30 days, so the workflow's state does not grow forever.
    const isNew = await context.state.setIfAbsent(`${prefix}/${id}`, true, { ttlSeconds: 30 * 24 * 3600 });
    if (!isNew) return { output: "duplicate", data: { id } };

    // Counted in one step as well: the new total comes back.
    const total = await context.state.increment(`${prefix}-count`);

    return { output: "new", data: { id, total } };
  },
};
