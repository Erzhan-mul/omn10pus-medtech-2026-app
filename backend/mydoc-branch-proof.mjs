// Closed, read-only MyDoc 1.1.0 §§1,19–21 check. The operator supplies one
// already approved directory and two exact selections. No HTTP route, token,
// appointment, patient or journal access. Results follow the input order.
import { MyDocReadError } from './mydoc-gateway.mjs';

const positive = n => Number.isSafeInteger(n) && n > 0;
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function selection(value) {
  const { branchId, serviceId, staffId, date } = value ?? {};
  if (!positive(branchId) || !positive(serviceId) || !positive(staffId) || !day(date) ||
      Object.keys(value).length !== 4) throw new MyDocReadError('request');
  return { branchId, serviceId, staffId, date };
}

export async function readTwoBranchProof(directory, selections) {
  if (!Array.isArray(selections) || selections.length !== 2) throw new MyDocReadError('request');
  const plan = Array.from(selections, selection); // Snapshot before the first await.
  if (plan[0].branchId === plan[1].branchId) throw new MyDocReadError('request');
  const sites = await directory.branches();
  if (sites.length !== 2 || !plan.every(p => sites.some(s => s.id === p.branchId))) {
    throw new MyDocReadError('scope');
  }

  const summary = [];
  for (const { branchId, serviceId, staffId, date } of plan) {
    const { services } = await directory.services({ branchId });
    // Null means not queried; zero means the scoped call returned no matches.
    const counts = { onlineServices: services.length, specialists: null, fittingWindows: null };
    summary.push(counts);
    if (!services.some(s => s.branch_id === branchId && s.id === serviceId)) continue;
    const staff = await directory.staff({ branchId, serviceIds: [serviceId] });
    counts.specialists = staff.length;
    const selected = staff.find(s => s.id === staffId);
    if (!positive(selected?.duration)) continue;
    const result = await directory.availability({ branchId, serviceIds: [serviceId], staffId, date });
    // A window is a range, not a single time slot or a confirmed appointment.
    // Use this specialist's duration, not the potentially shorter minimum.
    counts.fittingWindows = result.slots.filter(window =>
      window.to - window.from >= selected.duration && selected.duration >= result.min_duration
    ).length;
  }
  return summary;
}
