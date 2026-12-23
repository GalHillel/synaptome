export function auditProblems(text, exceptions, today) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return { problems: ['npm audit produced no JSON report'], accepted: [] };
  }
  if (report?.error || !report?.vulnerabilities || typeof report.vulnerabilities !== 'object') {
    const why = report?.error?.summary || report?.error?.code || report?.message || 'the report lists no vulnerabilities field';
    return { problems: [`npm audit did not finish: ${why}`], accepted: [] };
  }
  const problems = [];
  const accepted = [];
  for (const [name, v] of Object.entries(report.vulnerabilities)) {
    for (const via of v.via ?? []) {
      if (typeof via === 'string' || !['high', 'critical'].includes(via.severity)) continue;
      const id = /GHSA-[\w-]+/.exec(via.url ?? '')?.[0] ?? String(via.source);
      const ex = exceptions.find((e) => e.id === id && e.package === name);
      if (!ex) problems.push(`${name}: ${id} (${via.severity}) is not a listed exception`);
      else if (ex.expires < today) problems.push(`${name}: exception ${id} expired on ${ex.expires}; re-check for a fix`);
      else accepted.push(`accepted until ${ex.expires}: ${name} ${id} (${ex.via})`);
    }
  }
  return { problems, accepted };
}
