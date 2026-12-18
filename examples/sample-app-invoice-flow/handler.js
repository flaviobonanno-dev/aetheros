// Handler sandboxato: nessun require/process, stato solo via ctx.state.
function register(api) {
  const invoices = ctx => (ctx.state.invoices ??= []);
  api.tool("invoice.create", (input, ctx) => {
    const invoice = { id: `inv-${invoices(ctx).length + 1}`, customer: input.customer,
                      amount: input.amount, status: "draft", created_by: ctx.actor };
    invoices(ctx).push(invoice);
    return invoice;
  });
  api.tool("invoice.list", (input, ctx) => ({ invoices: invoices(ctx) }));
  api.tool("invoice.approve", (input, ctx) => {
    const invoice = invoices(ctx).find(i => i.id === input.id);
    if (!invoice) throw new Error(`Fattura sconosciuta: ${input.id}`);
    invoice.status = "approved";
    invoice.approved_by = ctx.actor;
    return invoice;
  });
  api.tool("invoice.cancel", (input, ctx) => {
    const invoice = invoices(ctx).find(i => i.id === input.id);
    if (!invoice) throw new Error(`Fattura sconosciuta: ${input.id}`);
    invoice.status = "cancelled";
    return invoice;
  });
}
