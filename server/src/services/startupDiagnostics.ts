type StartupStage = 'mongo_connect' | 'mongo_initialize';

// Never include the provider's message, URI, stack, or nested objects in logs.
export function startupDiagnostic(stage: StartupStage, error: unknown) {
    const e = error as { name?: unknown; code?: unknown; message?: unknown } | null;
    const name = typeof e?.name === 'string' ? e.name : '';
    const code = typeof e?.code === 'number' ? e.code : undefined;
    const message = typeof e?.message === 'string' ? e.message : '';
    let category = 'unknown';
    if (code === 18 || /authentication failed|bad auth|authenticationfailed/i.test(message)) {
        category = 'authentication';
    } else if (code === 13 || /not authorized|unauthorized/i.test(message)) {
        category = 'authorization';
    } else if (name === 'MongoParseError' || /invalid (?:connection string|scheme|uri)|uri malformed/i.test(message)) {
        category = 'invalid_uri';
    } else if (/ENOTFOUND|querySrv|EAI_AGAIN|ECONNREFUSED.*DNS/i.test(message)) {
        category = 'dns';
    } else if (/certificate|TLS|SSL/i.test(message)) {
        category = 'tls';
    } else if (name === 'MongooseServerSelectionError' || name === 'MongoServerSelectionError' ||
        /server selection|timed out|ECONNREFUSED|ECONNRESET|IP whitelist|IP allowlist/i.test(message)) {
        category = 'connectivity';
    }
    return { level: 'error', event: 'startup_failed', stage, category, code };
}
