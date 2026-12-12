/** Reversible process-env ownership across overlapping plugin scopes and reverse disposal. */
const slots = new Map<string, { base: string | undefined; owners: { value: string | undefined }[] }>();
export function ownEnv(key: string): { set(value: string): void; dispose(): void } {
  let slot = slots.get(key);
  if (!slot) { slot = { base: process.env[key], owners: [] }; slots.set(key, slot); }
  const owner: { value: string | undefined } = { value: undefined }; slot.owners.push(owner);
  let live = true;
  return {
    set(value) { if (!live) return; owner.value = value; if (slot!.owners.at(-1) === owner) process.env[key] = value; },
    dispose() {
      if (!live) return; live = false;
      const top = slot!.owners.at(-1) === owner;
      const untouched = process.env[key] === owner.value;
      slot!.owners.splice(slot!.owners.indexOf(owner), 1);
      if (top && untouched) {
        const next = slot!.owners.at(-1)?.value ?? slot!.base;
        if (next === undefined) delete process.env[key]; else process.env[key] = next;
      }
      if (!slot!.owners.length) slots.delete(key);
    },
  };
}
