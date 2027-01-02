// Les taches planifiees ne sont appelables qu'avec leur secret.
export function requireCronSecret(req: Request): Response | null {
  const expected = Deno.env.get('MAINTENANCE_CRON_SECRET');
  const received = req.headers.get('x-afrixa-cron-secret');
  if (!expected || received !== expected) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  return null;
}
