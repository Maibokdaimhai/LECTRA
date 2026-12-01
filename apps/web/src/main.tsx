import { StrictMode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { draftFieldIssues, responseFieldIssues, writtenAnswerLimit, writtenAnswerTotal, writtenSubmissionLimit, type DraftField, type FieldIssue } from './ui-validation';
import './theme.css';
type User = {
    id: string;
    displayName: string;
    role: 'OWNER' | 'RESPONDENT';
};
type Session = {
    authenticated: boolean;
    user: User | null;
    csrfToken: string;
    expiresAt: string | null;
};
type Scale = {
    min: 1;
    max: 5;
    minLabel: string;
    maxLabel: string;
    interpretation: string;
};
type Question = {
    id: string | null;
    position?: number;
    prompt: string;
    type: 'RATING' | 'TEXT' | 'SINGLE_CHOICE';
    options?: { id: string | null; label: string }[];
    required: boolean;
    ratingScale: Scale | null;
};
type Context = {
    course: {
        title: string;
        code: string;
    };
    section: {
        id: string;
        sectionCode: string;
    };
    lecture: {
        title: string;
        lectureDate: string;
    };
};
type Survey = {
    id: string;
    lectureId: string;
    title: string;
    status: 'DRAFT' | 'PUBLISHED' | 'CLOSED';
    mode: string;
    definitionRevision?: number;
    draftStudentIds?: string[] | null;
    context: Context;
    questions: Question[];
    privacyDisclosure: string;
};
type Item = {
    id: string;
    title?: string;
    code?: string;
    sectionCode?: string;
    sequence?: number;
    lectureDate?: string;
    existingSurvey?: {
        id: string;
    };
    status?: string;
    participation?: {
        submitted: boolean;
    };
    mode?: string;
    course?: Context['course'];
    section?: Context['section'];
    lecture?: Context['lecture'];
};
type Collection = {
    items: Item[];
    pagination: {
        total: number;
        limit: number;
        offset: number;
    };
};
type DraftSource = { starterKey: string; version: number } | { surveyId: string; expectedRevision: number };
type Starter = {
    key: string;
    version: number;
    title: string;
    privacyNote: string;
    questions: (Question & { category: string })[];
};
type MemberPage = {
    items: { id: string; displayName: string }[];
    pagination: Collection['pagination'];
};
type Answer = {
    questionId: string;
    value: string | number;
};
type Submission = {
    surveyId: string;
    submitted: boolean;
    answers?: Answer[] | null;
};
type Results = {
    responseCount: number;
    questions?: {
        questionId: string;
        prompt: string;
        type: string;
        ratingScale: Scale | null;
        mean?: string | null;
        answeredCount?: number;
        suppressed?: true;
        distribution?: {
            score?: number;
            optionId?: string;
            label?: string;
            count: number;
        }[];
        comments?: string[];
    }[];
};
class ApiError extends Error {
    constructor(public status: number, public code: string, message: string, public retryAfter?: number) { super(message); }
}
type Api = <T>(path: string, method?: string, body?: unknown, format?: 'csv') => Promise<T>;
const defaultScale = (): Scale => ({ min: 1, max: 5, minLabel: '', maxLabel: '', interpretation: '' });
function ErrorBox({ message, fields = [], focusKey }: {
    message: string;
    fields?: FieldIssue[];
    focusKey?: number;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const focusTrigger = focusKey ?? message;
    useEffect(() => { if (message)
        ref.current?.focus(); }, [focusTrigger]);
    return message ? <div ref={ref} className="error" role="alert" tabIndex={-1}>{message}{fields.length > 0 && <ul>{fields.map(field => <li key={field.target}><a href={`#${field.target}`} onClick={event => { event.preventDefault(); document.getElementById(field.target)?.focus(); }}>{field.message}</a></li>)}</ul>}</div> : null;
}
function fieldAttributes(id: string, fields: FieldIssue[]) {
    return fields.some(field => field.target === id) ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {};
}
function FieldError({ id, fields }: { id: string; fields: FieldIssue[] }) {
    const issue = fields.find(field => field.target === id);
    return issue ? <p className="field-error" id={`${id}-error`}>{issue.message}</p> : null;
}
const reason = (error: unknown) => error instanceof ApiError ? `${error.message} (${error.code})` : 'Connection interrupted. The outcome may be unknown. Check saved status before trying again.';
const formCodes = new Set(['INVALID_DEFINITION', 'INVALID_REQUEST', 'INVALID_ANSWERS', 'REVISION_CONFLICT', 'INVALID_STATE', 'SURVEY_ALREADY_EXISTS', 'RESPONSE_ALREADY_SUBMITTED', 'MODE_NOT_SUPPORTED', 'NOT_FOUND', 'FORBIDDEN_ROLE', 'AUTH_REQUIRED', 'SESSION_EXPIRED', 'CSRF_INVALID', 'ORIGIN_FORBIDDEN', 'BODY_TOO_LARGE', 'UNSUPPORTED_CONTENT', 'MALFORMED_JSON', 'ELIGIBILITY_EMPTY', 'ELIGIBILITY_INVALID', 'AUTH_SERVICE_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'INTERNAL_ERROR']);
const formReason = (error: unknown) => error instanceof ApiError ? `Request could not be completed.${formCodes.has(error.code) ? ` (${error.code})` : ''}` : reason(error);
function App() {
    const [session, setSession] = useState<Session | null>(null);
    const [loading, setLoading] = useState(true);
    const [health, setHealth] = useState('Checking service connection…');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [retryAt, setRetryAt] = useState(0);
    useEffect(() => { if (!retryAt)
        return; const timer = setTimeout(() => setRetryAt(0), Math.max(0, retryAt - Date.now())); return () => clearTimeout(timer); }, [retryAt]);
    const [pendingLogout, setPendingLogout] = useState(false);
    const retainedLogoutToken = useRef('');
    const generation = useRef(0);
    const token = useRef('');
    const bootstrapFlight = useRef<{ version: number; promise: Promise<Session> } | null>(null);
    const logoutPending = useRef(false);
    const identity = useRef('');
    const [verified, setVerified] = useState(true);
    const bootstrap = useCallback(async () => {
        if (logoutPending.current) return;
        const version = generation.current;
        let flight = bootstrapFlight.current;
        let applied = false;
        setLoading(true);
        try {
            // Drain an old flight before starting a new one: even ignored fetches
            // can still change cookies. Never adopt an older flight's identity.
            if (flight && flight.version !== version) {
                try { await flight.promise; } catch { /* fresh check below */ }
                if (version !== generation.current || logoutPending.current) return;
                if (bootstrapFlight.current === flight) bootstrapFlight.current = null;
                flight = bootstrapFlight.current?.version === version ? bootstrapFlight.current : null;
            }
            flight ??= { version, promise: (async () => {
                const response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
                const value = await response.json();
                if (!response.ok)
                    throw new ApiError(response.status, value.error?.code ?? 'UNAVAILABLE', value.error?.message ?? 'Service unavailable.');
                return value.data as Session;
            })() };
            bootstrapFlight.current = flight;
            const value = await flight.promise;
            if (flight.version !== generation.current || logoutPending.current)
                return;
            const nextIdentity = value.user ? `${value.user.id}:${value.user.role}` : '';
            if (identity.current !== nextIdentity) generation.current++;
            identity.current = nextIdentity;
            token.current = value.csrfToken;
            setVerified(true);
            setSession(value);
            applied = true;
        }
        catch (e) {
            if (version === generation.current && !logoutPending.current) {
                setError(reason(e));
                setVerified(false);
            }
        }
        finally {
            if (bootstrapFlight.current === flight) bootstrapFlight.current = null;
            if (version === generation.current || applied) setLoading(false);
        }
    }, []);
    useEffect(() => { void bootstrap(); const controller = new AbortController(); fetch('/api/health', { cache: 'no-store', signal: controller.signal }).then(r => { if (!r.ok)
        throw Error(); setHealth('Service connection ready.'); }).catch(() => { if (!controller.signal.aborted)
        setHealth('Service is unavailable.'); }); return () => { controller.abort(); }; }, [bootstrap]);
    useEffect(() => {
        const revalidate = () => { if (document.visibilityState === 'visible' && !pendingLogout)
            void bootstrap(); };
        document.addEventListener('visibilitychange', revalidate);
        return () => document.removeEventListener('visibilitychange', revalidate);
    }, [bootstrap, pendingLogout]);
    const api: Api = useCallback(async <T,>(path: string, method = 'GET', body?: unknown, format?: 'csv'): Promise<T> => {
        const version = generation.current;
        const response = await fetch(path, { method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000), headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': token.current }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        if (format === 'csv' && response.ok) {
            if (!/^text\/csv(?:;|$)/i.test(response.headers.get('Content-Type') ?? ''))
                throw new Error('Invalid download content.');
            const file = await response.blob();
            if (version !== generation.current)
                throw new Error('Account changed.');
            return file as T;
        }
        const value = response.status === 204 ? null : await response.json();
        if (version !== generation.current)
            throw new Error('Account changed.');
        if (!response.ok) {
            if (response.status === 401) {
                generation.current++;
                token.current = '';
                identity.current = '';
                setSession(null);
                setPassword('');
                setError('Your session ended. Log in again.');
                void bootstrap();
            }
            throw new ApiError(response.status, value?.error?.code ?? 'INTERNAL_ERROR', value?.error?.message ?? 'Request failed.', Number(response.headers.get('Retry-After')));
        }
        return value?.data as T;
    }, [bootstrap]);
    async function signIn(event: FormEvent) {
        event.preventDefault();
        if (busy || Date.now() < retryAt)
            return;
        setBusy(true);
        setError('');
        try {
            const result = await api<{
                user: User;
                csrfToken: string;
                expiresAt: string;
            }>('/api/auth/login', 'POST', { email, password });
            generation.current++;
            token.current = result.csrfToken;
            identity.current = `${result.user.id}:${result.user.role}`;
            setVerified(true);
            setSession({ authenticated: true, ...result });
        }
        catch (e) {
            setError(reason(e));
            if (e instanceof ApiError && e.status === 429)
                setRetryAt(Date.now() + (e.retryAfter ?? 900) * 1000);
            if (!(e instanceof ApiError) || [401, 403, 503].includes(e.status))
                await bootstrap();
        }
        finally {
            setPassword('');
            setBusy(false);
        }
    }
    async function logout() {
        if (busy)
            return;
        const retry = logoutPending.current;
        setBusy(true);
        logoutPending.current = true;
        setLoading(false);
        setPendingLogout(true);
        retainedLogoutToken.current ||= token.current;
        generation.current++;
        identity.current = '';
        setSession(null);
        setPassword('');
        setError('');
        try {
            if (retry) {
                // A stale bootstrap can install its cookie before its body/token
                // arrives. Drain it, then read the session for the current cookie;
                // neither response may reopen the authenticated workspace.
                const flight = bootstrapFlight.current;
                if (flight) {
                    try { await flight.promise; } catch { /* reconcile below */ }
                    if (bootstrapFlight.current === flight) bootstrapFlight.current = null;
                }
                const response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
                const value = await response.json();
                if (!response.ok || typeof value?.data?.csrfToken !== 'string' || !value.data.csrfToken)
                    throw Error();
                retainedLogoutToken.current = value.data.csrfToken;
            }
            // Exactly one POST per user action; failed reconciliation sends none.
            const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': retainedLogoutToken.current }, body: '{}', signal: AbortSignal.timeout(15000) });
            if (response.status !== 204)
                throw Error();
            retainedLogoutToken.current = '';
            token.current = '';
            logoutPending.current = false;
            setPendingLogout(false);
            await bootstrap();
        }
        catch {
            setError('Server sign-out is not confirmed. Private content is hidden. Retry sign-out.');
        }
        finally {
            setBusy(false);
        }
    }
    return <main><header className="brand"><div><p className="eyebrow">POST-LECTURE FEEDBACK</p><h1>LECTRA</h1></div><p role="status">{health}</p></header>
    <ErrorBox message={error}/>
    {loading && <p role="status">Checking your session…</p>}
    {!verified && !pendingLogout && <button disabled={loading} onClick={() => void bootstrap()}>Check session / reconnect</button>}
    {loading && !session ? null : pendingLogout ? <section className="card"><h2>Signing out</h2><p>Private content is hidden until sign-out is confirmed.</p><button disabled={busy} onClick={() => void logout()}>Retry sign-out</button></section> : session?.authenticated && session.user ? <>
      <div className="userbar"><span>{session.user.displayName} · {session.user.role === 'OWNER' ? 'Instructor' : 'Student'}</span><button onClick={() => void logout()} disabled={busy}>Log out</button></div>
      <fieldset className="workspace" disabled={loading || !verified}><legend className="sr-only">Classroom workspace</legend><Workspace key={`${session.user.id}:${session.user.role}`} user={session.user} api={api}/></fieldset>
    </> : <section className="card login"><h2>Log in</h2><p>Use your privately supplied LECTRA account.</p><form onSubmit={e => void signIn(e)}>
      <label>Email<input type="email" autoComplete="username" value={email} required onChange={e => setEmail(e.target.value)}/></label>
      <label>Password<input type="password" autoComplete="current-password" value={password} required onChange={e => setPassword(e.target.value)}/></label>
      <button disabled={busy || loading || !verified || !token.current || Date.now() < retryAt}>{busy ? 'Logging in…' : 'Log in'}</button>
    </form>{Date.now() < retryAt && <p role="status">Login is temporarily rate limited. Retry after {new Date(retryAt).toLocaleTimeString()}.</p>}
    <button className="secondary" disabled={busy} onClick={() => { void bootstrap(); }}>Check session / reconnect</button></section>}
  </main>;
}
function Selector({ path, label, api, onSelect, beforeChange = () => true, optionLabel }: {
    path: string;
    label: string;
    api: Api;
    onSelect: (item: Item | null) => void;
    beforeChange?: () => boolean;
    optionLabel?: (item: Item) => string;
}) {
    const [data, setData] = useState<Collection | null>(null), [offset, setOffset] = useState(0), [value, setValue] = useState(''), [error, setError] = useState('');
    useEffect(() => { let current = true; setData(null); setError(''); api<Collection>(`${path}${path.includes('?') ? '&' : '?'}offset=${offset}`).then(d => { if (current)
        setData(d); }).catch(e => { if (current)
        setError(reason(e)); }); return () => { current = false; }; }, [path, offset, api]);
    return <section><ErrorBox message={error}/><label>{label}<select aria-label={label} value={value} disabled={!data} onChange={e => { if (!beforeChange()) return; setValue(e.target.value); onSelect(data?.items.find(i => i.id === e.target.value) ?? null); }}><option value="">Choose {label.toLowerCase()}</option>{data?.items.map(i => <option key={i.id} value={i.id}>{optionLabel ? optionLabel(i) : (i.code ?? i.sectionCode ?? i.title)}{i.sequence ? ` · Lecture ${i.sequence}` : ''}</option>)}</select></label>{!data && !error && <p>Loading {label.toLowerCase()}…</p>}{data && !data.items.length && <p>No {label.toLowerCase()} available.</p>}{data && data.pagination.total > 20 && <div className="actions"><button type="button" disabled={offset === 0} onClick={() => { if (!beforeChange()) return; setOffset(Math.max(0, offset - 20)); setValue(''); onSelect(null); }}>Previous {label.toLowerCase()}</button><button type="button" disabled={offset + 20 >= data.pagination.total} onClick={() => { if (!beforeChange()) return; setOffset(offset + 20); setValue(''); onSelect(null); }}>Next {label.toLowerCase()}</button></div>}</section>;
}
function Workspace({ user, api }: {
    user: User;
    api: Api;
}) {
    const [course, setCourse] = useState<Item | null>(null), [section, setSection] = useState<Item | null>(null), [lecture, setLecture] = useState<Item | null>(null), [selected, setSelected] = useState(''), [revision, setRevision] = useState(0), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const [createUncertain, setCreateUncertain] = useState(false);
    const [navigationBlocked, setNavigationBlocked] = useState(false);
    const beforeNavigate = () => !navigationBlocked || window.confirm('Discard unsaved edits or unresolved changes and leave this survey?');
    async function checkCreated() {
        if (!section || !lecture || busy) return;
        setBusy(true); setError('');
        try {
            let offset = 0;
            while (true) {
                const data = await api<Collection>(`/api/sections/${section.id}/lectures?offset=${offset}`);
                const current = data.items.find(item => item.id === lecture.id);
                if (current) { setLecture(current); setSelected(current.existingSurvey?.id ?? ''); setCreateUncertain(false); return; }
                offset += data.pagination.limit;
                if (offset >= data.pagination.total) throw new Error('Lecture no longer available.');
            }
        } catch (e) { setError(reason(e)); } finally { setBusy(false); }
    }
    async function create(source?: DraftSource) { if (!lecture || busy || createUncertain)
        return; setBusy(true); setError(''); try {
        const result = await api<Survey>('/api/surveys', 'POST', { lectureId: lecture.id, ...(source ? { source } : {}) });
        setSelected(result.id);
        setRevision(r => r + 1);
    }
    catch (e) {
        setError(reason(e));
        setCreateUncertain(!(e instanceof ApiError) || e.status >= 500 || e.code === 'SURVEY_ALREADY_EXISTS');
    }
    finally {
        setBusy(false);
    } }
    return <><h2>{user.role === 'OWNER' ? 'Your classroom feedback' : 'Your eligible surveys'}</h2><ErrorBox message={error}/>
    {user.role === 'OWNER' && <section className="card selectors"><Selector beforeChange={beforeNavigate} label="Course" path="/api/courses" api={api} onSelect={i => { setCreateUncertain(false); setCourse(i); setSection(null); setLecture(null); setSelected(''); }}/>
      {course && <Selector beforeChange={beforeNavigate} key={course.id} label="Section" path={`/api/sections?courseId=${course.id}`} api={api} onSelect={i => { setCreateUncertain(false); setSection(i); setLecture(null); setSelected(''); }}/>}
      {section && <Selector beforeChange={beforeNavigate} key={`${section.id}:${revision}`} label="Lecture" path={`/api/sections/${section.id}/lectures`} api={api} onSelect={i => { setCreateUncertain(false); setLecture(i); setSelected(i?.existingSurvey?.id ?? ''); }}/>}
      {lecture && !selected && <DraftCreation key={lecture.id} api={api} busy={busy || createUncertain}
        create={source => void create(source)}/>}
      {createUncertain && <><p>Creation outcome needs checking before another create attempt.</p><button disabled={busy} onClick={() => void checkCreated()}>Check persisted lecture</button></>}
    </section>}
    {!selected && <SurveyList key={revision} api={api} select={setSelected} owner={user.role === 'OWNER'}/>}
    {selected && <><button className="secondary" onClick={() => { if (!beforeNavigate()) return; setSelected(''); setLecture(null); setRevision(r => r + 1); }}>Back to survey list</button><SurveyDetail key={selected} id={selected} api={api} owner={user.role === 'OWNER'} navigationBlocked={setNavigationBlocked} deleted={() => { setSelected(''); setLecture(null); setRevision(r => r + 1); }}/></>}
  </>;
}
function DraftCreation({ api, busy, create }: { api: Api; busy: boolean; create: (source?: DraftSource) => void }) {
    const [panel, setPanel] = useState<'starter' | 'copy' | null>(null);
    const [starter, setStarter] = useState<Starter | null>(null);
    const [survey, setSurvey] = useState<Survey | null>(null);
    const [sourceId, setSourceId] = useState('');
    const [sourceRefresh, setSourceRefresh] = useState(0);
    const [error, setError] = useState('');
    useEffect(() => {
        const path = panel === 'starter' ? '/api/survey-starters/lecture-feedback/1'
            : panel === 'copy' && sourceId ? '/api/surveys/' + sourceId : null;
        if (!path) return;
        let current = true;
        if (panel === 'starter') {
            api<Starter>(path).then(value => { if (current) setStarter(value); })
                .catch(e => { if (current) setError(reason(e)); });
        } else {
            api<Survey>(path).then(value => { if (current) setSurvey(value); })
                .catch(e => { if (current) setError(reason(e)); });
        }
        return () => { current = false; };
    }, [panel, sourceId, sourceRefresh, api]);
    function open(next: 'starter' | 'copy') {
        setError(''); setStarter(null); setSurvey(null); setSourceId('');
        setPanel(current => current === next ? null : next);
    }
    return <fieldset className="draft-creation" disabled={busy}><legend>Draft creation</legend>
        <div className="actions">
            <button onClick={() => create()}>Create draft</button>
            <button onClick={() => open('starter')} aria-expanded={panel === 'starter'}>Preview Starter Questionnaire</button>
            <button onClick={() => open('copy')} aria-expanded={panel === 'copy'}>Copy a survey</button>
        </div>
        <ErrorBox message={error}/>
        {panel === 'starter' && (starter ? <section aria-label="Starter preview">
            <h3>{starter.title}</h3><p>{starter.key} · Version {starter.version}</p><p>{starter.privacyNote}</p>
            <ol>{starter.questions.map(q => <li key={q.category}>
                <strong>{q.category} · {q.required ? 'Required' : 'Optional'}</strong><p>{q.prompt}</p>
                {q.ratingScale && <p>1: {q.ratingScale.minLabel} · 5: {q.ratingScale.maxLabel}. {q.ratingScale.interpretation}</p>}
            </li>)}</ol>
            <button onClick={() => create({ starterKey: starter.key, version: starter.version })}>Use Starter Questionnaire</button>
        </section> : !error && <p role="status">Loading starter…</p>)}
        {panel === 'copy' && <section>
            <Selector label="Source survey" path="/api/surveys" api={api}
                optionLabel={item => `${item.title || 'Untitled draft'} · ${item.lecture?.title} · ${item.status}`}
                onSelect={item => { setError(''); setSurvey(null); setSourceId(item?.id ?? ''); }}/>
            {sourceId && !survey && !error && <p role="status">Reading source revision…</p>}
            {survey && <><p>{survey.title || 'Untitled draft'} · Revision {survey.definitionRevision}</p>
                <Questionnaire survey={survey}/>
                <div className="actions">
                    <button onClick={() => create({ surveyId: survey.id, expectedRevision: survey.definitionRevision! })}>Copy as identified draft</button>
                    <button onClick={() => { setSurvey(null); setError(''); setSourceRefresh(value => value + 1); }}>Refresh source survey</button>
                </div>
            </>}
        </section>}
    </fieldset>;
}
function SurveyHistoryFilters({ api, apply }: {
    api: Api;
    apply: (filters: URLSearchParams) => void;
}) {
    const [course, setCourse] = useState<Item | null>(null);
    const [section, setSection] = useState<Item | null>(null);
    return <form onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const filters = new URLSearchParams();
        for (const key of ['dateFrom', 'dateTo', 'status']) {
            const value = fields.get(key);
            if (typeof value === 'string' && value)
                filters.set(key, value);
        }
        if (course) filters.set('courseId', course.id);
        if (section) filters.set('sectionId', section.id);
        apply(filters);
    }}>
        <div className="selectors">
            <Selector label="History course" path="/api/courses" api={api} onSelect={item => { setCourse(item); setSection(null); }}/>
            {course && <Selector key={course.id} label="History section" path={`/api/sections?courseId=${course.id}`} api={api} onSelect={setSection}/>}
            <label>Lecture date from<input name="dateFrom" type="date"/></label>
            <label>Lecture date to<input name="dateTo" type="date"/></label>
            <label>Survey state<select name="status"><option value="">Any state</option><option value="DRAFT">Draft</option><option value="PUBLISHED">Published</option><option value="CLOSED">Closed</option></select></label>
        </div>
        <button type="submit">Apply filters</button>
    </form>;
}
type Trends = {
    course: { code: string; title: string };
    section: { code: string; term: string } | null;
    dateFrom: string | null;
    dateTo: string | null;
    metrics: {
        mode: 'ANONYMOUS' | 'IDENTIFIED';
        metricVersion: string;
        prompt: string;
        ratingScale: Scale;
        mean: string;
        answeredCount: number;
        lectureCount: number;
        lectures: {
            questionId: string;
            surveyId: string;
            lectureTitle: string;
            lectureDate: string;
            sectionCode: string;
            term: string;
            mean: string;
            answeredCount: number;
        }[];
    }[];
};

function SurveyTrends({ api, select }: { api: Api; select: (id: string) => void }) {
    const [course, setCourse] = useState<Item | null>(null);
    const [section, setSection] = useState<Item | null>(null);
    const [data, setData] = useState<Trends | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    async function load(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!course || pending) return;
        const fields = new FormData(event.currentTarget);
        const filters = new URLSearchParams({ courseId: course.id });
        if (section) filters.set('sectionId', section.id);
        for (const key of ['dateFrom', 'dateTo']) {
            const value = fields.get(key);
            if (typeof value === 'string' && value) filters.set(key, value);
        }
        setData(null);
        setError('');
        setPending(true);
        try {
            setData(await api<Trends>(`/api/trends?${filters}`));
        } catch (error) {
            setError(reason(error));
        } finally {
            setPending(false);
        }
    }
    return <section aria-label="Comparable trends">
        <form onSubmit={event => void load(event)}>
            <fieldset>
                <legend>Comparable trends</legend>
                <div className="selectors">
                    <Selector label="Trends course" path="/api/courses" api={api} onSelect={item => { setCourse(item); setSection(null); }}/>
                    {course && <Selector key={course.id} label="Trends section" path={`/api/sections?courseId=${course.id}`} api={api} onSelect={setSection}/>}
                    <label>Trend date from<input name="dateFrom" type="date"/></label>
                    <label>Trend date to<input name="dateTo" type="date"/></label>
                </div>
                <button type="submit" disabled={!course || pending}>Load trends</button>
            </fieldset>
        </form>
        <ErrorBox message={error}/>
        {pending && <p role="status">Loading trends…</p>}
        {data && <>
            <h4>{data.course.code} · {data.course.title}</h4>
            <p>{data.section ? `Section ${data.section.code} · ${data.section.term}` : 'All your sections'} · {data.dateFrom ?? 'Earliest lecture'} to {data.dateTo ?? 'Latest lecture'}</p>
            {!data.metrics.length && <p role="status">No comparable results match these filters.</p>}
            {data.metrics.map(metric => <article className="result" key={JSON.stringify([metric.mode, metric.metricVersion, metric.prompt, metric.ratingScale])}>
                <h4>{metric.prompt}</h4>
                <p>{metric.mode === 'ANONYMOUS' ? 'Anonymous' : 'Identified'} · {metric.metricVersion} · 1: {metric.ratingScale.minLabel} · 5: {metric.ratingScale.maxLabel}</p>
                <p>{metric.ratingScale.interpretation}</p>
                <p>Weighted mean <strong>{metric.mean}</strong> · {metric.answeredCount} {metric.answeredCount === 1 ? 'answer' : 'answers'} · {metric.lectureCount} {metric.lectureCount === 1 ? 'lecture' : 'lectures'}</p>
                <ul className="survey-list">
                    {metric.lectures.map(lecture => <li key={lecture.questionId}>
                        <div><strong>{lecture.lectureTitle}</strong><p>{lecture.lectureDate} · Section {lecture.sectionCode} · {lecture.term}</p>
                        <p>Mean {lecture.mean} · {lecture.answeredCount} {lecture.answeredCount === 1 ? 'answer' : 'answers'}</p></div>
                        <button className="secondary" aria-label={`Open survey for ${lecture.lectureTitle}`} onClick={() => select(lecture.surveyId)}>Open survey</button>
                    </li>)}
                </ul>
            </article>)}
        </>}
    </section>;
}

function SurveyList({ api, select, owner }: {
    api: Api;
    select: (id: string) => void;
    owner: boolean;
}) {
    const [data, setData] = useState<Collection | null>(null), [offset, setOffset] = useState(0), [error, setError] = useState(''), [refresh, setRefresh] = useState(0);
    const [filterPanel, setFilterPanel] = useState<'unopened' | 'open' | 'closed'>('unopened');
    const [filterQuery, setFilterQuery] = useState('');
    const [filterForm, setFilterForm] = useState(0);
    const [showTrends, setShowTrends] = useState(false);
    function apply(filters: URLSearchParams) {
        setError('');
        setOffset(0);
        setFilterQuery(filters.toString());
    }
    useEffect(() => {
        let active = true;
        setData(null);
        const params = new URLSearchParams(filterQuery);
        params.set('offset', String(offset));
        api<Collection>(`/api/surveys?${params}`).then(d => {
            if (active) setData(d);
        }).catch(e => { if (active) setError(reason(e)); });
        return () => { active = false; };
    }, [api, offset, refresh, filterQuery]);
    return <section className="card"><h3>Surveys</h3><ErrorBox message={error}/>
    {owner && <div>
        <button type="button" className="secondary" aria-expanded={filterPanel === 'open'} onClick={() => setFilterPanel(panel => panel === 'open' ? 'closed' : 'open')}>History filters</button>
        {filterPanel !== 'unopened' && <div hidden={filterPanel !== 'open'}><SurveyHistoryFilters key={filterForm} api={api} apply={apply}/></div>}
        {filterQuery && <button type="button" className="secondary" onClick={() => { apply(new URLSearchParams()); setFilterForm(form => form + 1); }}>Clear history filters</button>}
        <button type="button" className="secondary" aria-expanded={showTrends} onClick={() => setShowTrends(open => !open)}>Comparable trends</button>
        {showTrends && <SurveyTrends api={api} select={select}/>}
    </div>}
    <button className="secondary" onClick={() => { setError(''); setRefresh(r => r + 1); }}>Refresh surveys</button>{!data && !error && <p role="status">Loading surveys…</p>}{data && !data.items.length && <p>{filterQuery ? 'No surveys match the filters.' : 'No surveys available.'}</p>}
    <ul className="survey-list">{data?.items.map(s => <li key={s.id}><div><strong>{s.title || 'Untitled draft'}</strong><p>{s.course?.code} · {s.course?.title} · Section {s.section?.sectionCode} · {s.lecture?.title} · {s.lecture?.lectureDate} · {s.mode} · {s.status}{s.participation ? ` · ${s.participation.submitted ? 'Submitted' : 'Not submitted'}` : ''}</p></div><button onClick={() => select(s.id)}>Open survey</button></li>)}</ul>
    {data && <div className="actions"><button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>Previous page</button><span>{data.pagination.total} surveys</span><button disabled={offset + 20 >= data.pagination.total} onClick={() => setOffset(offset + 20)}>Next page</button></div>}
  </section>;
}
function SurveyDetail({ id, api, owner, deleted, navigationBlocked }: {
    id: string;
    api: Api;
    owner: boolean;
    deleted: () => void;
    navigationBlocked: (value: boolean) => void;
}) {
    const [survey, setSurvey] = useState<Survey | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
    const [needsCheck, setNeedsCheck] = useState(false);
    const [editorBlocked, setEditorBlocked] = useState(false);
    const [noteBlocked, setNoteBlocked] = useState(false);
    useEffect(() => { navigationBlocked(editorBlocked || noteBlocked || needsCheck || busy); return () => navigationBlocked(false); }, [editorBlocked, noteBlocked, needsCheck, busy, navigationBlocked]);
    async function reconcile() {
        if (busy) return;
        setBusy(true); setError('');
        try { setSurvey(await api<Survey>(`/api/surveys/${id}`)); setNeedsCheck(false); }
        catch (e) {
            if (e instanceof ApiError && e.status === 404) { deleted(); return; }
            setError(reason(e));
        } finally { setBusy(false); }
    }
    useEffect(() => { let active = true; setSurvey(null); api<Survey>(`/api/surveys/${id}`).then(s => { if (active)
        setSurvey(s); }).catch(e => { if (active)
        setError(reason(e)); }); return () => { active = false; }; }, [id, api, refresh]);
    async function action(name: 'publish' | 'close' | 'delete') {
        if (!survey || busy || needsCheck || editorBlocked)
            return;
        if (name === 'delete' && !window.confirm('Delete this Draft permanently? Its unsaved definition cannot be recovered.')) return;
        if (name === 'publish' && !window.confirm(`Publishing freezes the title, questions, rating scales and eligible student list. This survey is ${survey.mode === 'ANONYMOUS' ? 'anonymous' : 'identified'}. Eligible students can submit once. Publish this survey?`)) return;
        if (name === 'close' && !window.confirm(`Closing permanently stops submissions and makes ${survey.mode === 'ANONYMOUS' ? 'eligible aggregate results' : 'scores and written feedback'} available to you. This survey cannot be reopened. Close this survey?`)) return;
        setBusy(true);
        setError('');
        try {
            if (name === 'delete') {
                await api(`/api/surveys/${id}`, 'DELETE', { expectedRevision: survey.definitionRevision });
                deleted();
            }
            else {
                const saved = await api<Survey>(`/api/surveys/${id}/${name}`, 'POST', name === 'publish' ? { expectedRevision: survey.definitionRevision } : {});
                setSurvey(saved);
            }
        }
        catch (e) {
            setError(reason(e));
            setNeedsCheck(true);
        }
        finally {
            setBusy(false);
        }
    }
    return <section className="card"><ErrorBox message={error}/>{needsCheck && <><p>The mutation outcome needs checking. No request will be replayed automatically.</p><button disabled={busy} onClick={() => void reconcile()}>Check persisted survey</button></>}{!survey ? <><p>Loading survey…</p><button onClick={() => { setError(''); setRefresh(r => r + 1); }}>Reload survey</button></> : <>
    <p className="eyebrow">{survey.context.course.code} · Section {survey.context.section.sectionCode} · {survey.context.lecture.lectureDate}</p><h2>{survey.title || 'Untitled draft'}</h2><p>{survey.context.lecture.title} · <strong>{survey.status}</strong></p>
    <p className="disclosure">{survey.privacyDisclosure}</p>
    {owner && survey.status === 'DRAFT' ? <DraftEditor survey={survey} api={api} saved={setSurvey} publish={() => void action('publish')} busy={busy || needsCheck} blocked={setEditorBlocked}/> : <>
      {!owner && <ResponseForm survey={survey} api={api} navigationBlocked={navigationBlocked} refreshSurvey={async () => {
        const latest = await api<Survey>(`/api/surveys/${id}`);
        setSurvey(latest);
        return latest;
      }}/>}
      {owner && <><Questionnaire survey={survey}/><ResultsView key={survey.status} id={id} api={api} anonymous={survey.mode === 'ANONYMOUS'} noteBlocked={setNoteBlocked}/>{survey.status === 'PUBLISHED' && <button disabled={busy || needsCheck} onClick={() => void action('close')}>{busy ? 'Closing…' : 'Close survey'}</button>}</>}
    </>}
    {owner && survey.status === 'DRAFT' && <button className="danger" disabled={busy || needsCheck || editorBlocked} onClick={() => void action('delete')}>Delete draft</button>}
  </>}</section>;
}
function Questionnaire({ survey }: { survey: Survey }) {
    return <section aria-label="Frozen questionnaire"><h3>{survey.status === 'DRAFT' ? 'Saved questionnaire' : 'Frozen questionnaire'}</h3><p>Read-only · {survey.mode}</p>
      {survey.questions.map((q, index) => <section key={q.id ?? index}><h4>{index + 1}. {q.prompt}</h4><p>{q.type === 'RATING' ? 'Rating 1–5' : q.type === 'SINGLE_CHOICE' ? 'Single choice' : 'Written feedback'} · {q.required ? 'Required' : 'Optional'}</p>{q.options && <ol>{q.options.map(option => <li key={option.id ?? option.label}>{option.label}</li>)}</ol>}{q.ratingScale && <><p>1: {q.ratingScale.minLabel} · 5: {q.ratingScale.maxLabel}</p><p>{q.ratingScale.interpretation}</p></>}</section>)}
    </section>;
}
function EligibilitySubset({ sectionId, api, selected, change }: {
    sectionId: string;
    api: Api;
    selected: string[];
    change: (ids: string[]) => void;
}) {
    const [offset, setOffset] = useState(0);
    const [data, setData] = useState<MemberPage | null>(null);
    const [error, setError] = useState('');
    useEffect(() => {
        let current = true;
        api<MemberPage>(`/api/sections/${sectionId}/members?offset=${offset}`)
            .then(value => { if (current) setData(value); })
            .catch(e => { if (current) setError(reason(e)); });
        return () => { current = false; };
    }, [sectionId, offset, api]);
    function navigate(next: number) {
        setData(null); setError(''); setOffset(next);
    }
    return <div>
        <ErrorBox message={error}/>
        <p>{selected.length} selected</p>
        {data?.items.map(member => <label key={member.id} className="check">
            <input type="checkbox" checked={selected.includes(member.id)}
                onChange={e => change(e.target.checked ? [...selected, member.id] : selected.filter(id => id !== member.id))}/>
            {member.displayName}</label>)}
        {!data && !error && <p role="status">Loading Section members…</p>}
        {data && !data.items.length && <p>No Section members available.</p>}
        {data && (offset > 0 || data.pagination.total > data.pagination.limit) && <div className="actions">
            <button type="button" disabled={offset === 0} onClick={() => navigate(offset - data.pagination.limit)}>Previous members</button>
            <button type="button" disabled={offset + data.pagination.limit >= data.pagination.total}
                onClick={() => navigate(offset + data.pagination.limit)}>Next members</button>
        </div>}
        {selected.length > 0 && <button type="button" onClick={() => change([])}>Clear selected members</button>}
    </div>;
}
function DraftEditor({ survey, api, saved, publish, busy, blocked }: {
    survey: Survey;
    api: Api;
    saved: (s: Survey) => void;
    publish: () => void;
    busy: boolean;
    blocked: (value: boolean) => void;
}) {
    type EditorQuestion = Question & { editorKey: string };
    const formId = useId(), serial = useRef(0), pendingFocus = useRef<string | null>(null);
    function editable(items: Question[], previous: EditorQuestion[] = []): EditorQuestion[] {
        return items.map((q, index) => ({ ...q, editorKey: previous.find(old => q.id && old.id === q.id)?.editorKey ?? (previous[index]?.id === null ? previous[index].editorKey : undefined) ?? q.id ?? `new-${serial.current++}` }));
    }
    const [baseline, setBaseline] = useState(survey);
    const [mode, setMode] = useState(survey.mode);
    const [selectedMembers, setSelectedMembers] = useState(survey.draftStudentIds ?? null);
    const [needsCheck, setNeedsCheck] = useState(false), [persisted, setPersisted] = useState<Survey | null>(null), [checking, setChecking] = useState(false);
    const [title, setTitle] = useState(survey.title), [questions, setQuestions] = useState<EditorQuestion[]>(() => editable(survey.questions)), [dirty, setDirty] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('');
    const [validation, setValidation] = useState<'draft' | 'publish' | null>(null), [errorAttempt, setErrorAttempt] = useState(0);
    const titleId = `${formId}-title`, addId = `${formId}-add`;
    const questionId = (index: number, field: DraftField) => `${formId}-${questions[index]!.editorKey}-${field}`;
    const validate = (publishing: boolean) => draftFieldIssues(title, questions, { title: titleId, add: addId, question: questionId }, publishing);
    const fields = validation ? validate(validation === 'publish') : [];
    useLayoutEffect(() => { if (pendingFocus.current) { document.getElementById(pendingFocus.current)?.focus(); pendingFocus.current = null; } }, [questions]);
    useEffect(() => { blocked(saving || needsCheck || checking || dirty); return () => blocked(false); }, [saving, needsCheck, checking, dirty, blocked]);
    useEffect(() => {
        if (!dirty && !needsCheck && !saving) { setBaseline(survey); setMode(survey.mode); setSelectedMembers(survey.draftStudentIds ?? null); setTitle(survey.title); setQuestions(old => editable(survey.questions, old)); }
    }, [survey, dirty, needsCheck, saving]);
    function change(index: number, patch: Partial<Question>) { setDirty(true); setQuestions(q => q.map((v, i) => i === index ? { ...v, ...patch } : v)); }
    function changeQuestionType(index: number, type: Question['type']) {
        const options = type === 'SINGLE_CHOICE' ? [{ id: null, label: '' }, { id: null, label: '' }] : undefined;
        change(index, { type, options, ratingScale: type === 'RATING' ? defaultScale() : null });
    }
    function moveUp(index: number) {
        if (!index) return;
        pendingFocus.current = questionId(index, 'prompt');
        setDirty(true); setQuestions(old => { const items = [...old]; [items[index - 1], items[index]] = [items[index]!, items[index - 1]!]; return items; });
    }
    function remove(index: number) {
        const remaining = questions.filter((_, i) => i !== index), next = remaining[index] ?? remaining[index - 1];
        pendingFocus.current = next ? `${formId}-${next.editorKey}-prompt` : addId;
        setDirty(true); setQuestions(remaining);
    }
    function publishDraft() {
        if (validate(true).length) { setValidation('publish'); setError('Check the form fields before publishing.'); setErrorAttempt(n => n + 1); return; }
        setError(''); setValidation(null); publish();
    }
    async function checkPersisted() {
        if (checking || saving) return;
        setChecking(true); setError(''); setValidation(null);
        try { setPersisted(await api<Survey>(`/api/surveys/${survey.id}`)); }
        catch (e) { setError(formReason(e)); setErrorAttempt(n => n + 1); } finally { setChecking(false); }
    }
    function acceptPersisted(reapply: boolean) {
        if (!persisted) return;
        if (reapply) {
            const ids = new Set(persisted.questions.map(q => q.id));
            setQuestions(old => old.map(q => {
                const current = persisted.questions.find(question => question.id === q.id);
                const optionIds = new Set(current?.options?.map(option => option.id));
                return { ...q, id: q.id && ids.has(q.id) ? q.id : null,
                    options: q.options?.map(option => ({ ...option, id: optionIds.has(option.id) ? option.id : null })) };
            }));
            setDirty(true);
        } else { setMode(persisted.mode); setSelectedMembers(persisted.draftStudentIds ?? null); setTitle(persisted.title); setQuestions(old => editable(persisted.questions, old)); setDirty(false); }
        setBaseline(persisted); saved(persisted); setNeedsCheck(false); setPersisted(null); setError(''); setValidation(null);
    }
    async function save(e: FormEvent) { e.preventDefault(); if (saving || busy || needsCheck) return;
        if (mode === 'ANONYMOUS' && questions.some(question => question.type === 'TEXT')) {
            setError('Remove written questions before switching to anonymous.');
            setErrorAttempt(attempt => attempt + 1);
            return;
        }
        setSaving(true); setError(''); setValidation(null); try {
        const value = await api<Survey>(`/api/surveys/${survey.id}`, 'PATCH', { expectedRevision: baseline.definitionRevision, title,
            ...(selectedMembers !== (baseline.draftStudentIds ?? null) ? { draftStudentIds: selectedMembers } : {}),
            ...(mode !== baseline.mode ? { mode } : {}), questions: questions.map(({ id, prompt, type, required, ratingScale, options }) => ({ id, prompt, type, required, ratingScale, ...(type === 'SINGLE_CHOICE' ? { options } : {}) })) });
        setBaseline(value); setMode(value.mode); setSelectedMembers(value.draftStudentIds ?? null); setTitle(value.title); setQuestions(old => editable(value.questions, old));
        saved(value);
        setDirty(false);
    }
    catch (e) {
        setError(formReason(e)); setErrorAttempt(n => n + 1);
        if (e instanceof ApiError && e.status === 422 && validate(false).length) setValidation('draft');
        if (!(e instanceof ApiError) || e.status >= 500 || e.status === 409) { setNeedsCheck(true); setPersisted(null); }
    }
    finally {
        setSaving(false);
    } }
    return <><form onSubmit={e => void save(e)}><ErrorBox message={validation && !fields.length ? '' : error} fields={fields} focusKey={errorAttempt}/><fieldset disabled={saving || busy || checking}><legend className="sr-only">Draft definition</legend><label>Survey title<input id={titleId} {...fieldAttributes(titleId, fields)} value={title} onChange={e => { setTitle(e.target.value); setDirty(true); }}/></label><FieldError id={titleId} fields={fields}/>
    <label>Privacy mode<select aria-label="Privacy mode" value={mode} onChange={e => { setMode(e.target.value); setDirty(true); }}>
      <option value="IDENTIFIED">Identified</option><option value="ANONYMOUS">Anonymous</option>
    </select></label>
    {mode === 'ANONYMOUS' && <p>Anonymous surveys do not collect written feedback. Remove any written questions before saving.</p>}
    <fieldset><legend>Eligible students</legend>
        <label>Eligibility<select aria-label="Eligibility" value={selectedMembers === null ? 'all' : 'subset'}
            onChange={e => { setSelectedMembers(e.target.value === 'all' ? null : []); setDirty(true); }}>
            <option value="all">All Section members</option><option value="subset">Selected Section members</option>
        </select></label>
        {selectedMembers !== null && <EligibilitySubset sectionId={survey.context.section.id} api={api} selected={selectedMembers}
            change={ids => { setSelectedMembers(ids); setDirty(true); }}/>}
    </fieldset>
    {questions.map((q, index) => <fieldset key={q.editorKey}><legend>Question {index + 1}</legend><label>Prompt<input id={questionId(index, 'prompt')} {...fieldAttributes(questionId(index, 'prompt'), fields)} value={q.prompt} onChange={e => change(index, { prompt: e.target.value })}/></label><FieldError id={questionId(index, 'prompt')} fields={fields}/><label>Question type<select id={questionId(index, 'type')} {...fieldAttributes(questionId(index, 'type'), fields)} value={q.type} onChange={e => changeQuestionType(index, e.target.value as Question['type'])}><option value="RATING">Rating 1–5</option><option value="SINGLE_CHOICE">Single choice</option><option value="TEXT" disabled={mode === 'ANONYMOUS'}>Written feedback</option></select></label><FieldError id={questionId(index, 'type')} fields={fields}/>
      <label className="check"><input type="checkbox" checked={q.required} onChange={e => change(index, { required: e.target.checked })}/>Required</label>
      {q.type === 'SINGLE_CHOICE' && q.options && <div>
        {q.options.map((option, position) => {
          const target = questionId(index, `option-${position}`);
          return <div key={option.id ?? position}>
            <label>Option {position + 1}<input id={target} value={option.label} {...fieldAttributes(target, fields)}
              onChange={e => change(index, { options: q.options!.map((value, i) => i === position ? { ...value, label: e.target.value } : value) })}/></label>
            <FieldError id={target} fields={fields}/>
            <div className="actions">
              <button type="button" disabled={position === 0} onClick={() => {
                const reordered = q.options!.slice();
                [reordered[position - 1], reordered[position]] = [reordered[position]!, reordered[position - 1]!];
                change(index, { options: reordered });
              }}>Move option {position + 1} up</button>
              <button type="button" disabled={q.options!.length === 2}
                onClick={() => change(index, { options: q.options!.filter((_, i) => i !== position) })}>Remove option {position + 1}</button>
            </div>
          </div>;
        })}
        <button type="button" disabled={q.options.length >= 6}
          onClick={() => change(index, { options: [...q.options!, { id: null, label: '' }] })}>Add option</button>
      </div>}
      {q.ratingScale && <div className="scale-editor">{(['minLabel', 'maxLabel', 'interpretation'] as const).map(key => <div key={key}><label>{key === 'minLabel' ? 'Score 1 label' : key === 'maxLabel' ? 'Score 5 label' : 'Scale interpretation'}<input id={questionId(index, key)} {...fieldAttributes(questionId(index, key), fields)} value={q.ratingScale![key]} onChange={e => change(index, { ratingScale: { ...q.ratingScale!, [key]: e.target.value } })}/></label><FieldError id={questionId(index, key)} fields={fields}/></div>)}</div>}
      <div className="actions"><button type="button" disabled={index === 0} onClick={() => moveUp(index)}>Move question {index + 1} up</button><button type="button" onClick={() => remove(index)}>Remove question {index + 1}</button></div>
    </fieldset>)}
    <div className="actions"><button id={addId} type="button" disabled={questions.length >= 10 || saving} onClick={() => { setDirty(true); setQuestions(q => [...q, { id: null, editorKey: `new-${serial.current++}`, prompt: '', type: 'RATING', required: true, ratingScale: defaultScale() }]); }}>Add question</button><button disabled={saving || busy || needsCheck}>{saving ? 'Saving…' : 'Save draft'}</button></div><FieldError id={addId} fields={fields}/>
  </fieldset></form><p>{dirty ? 'Unsaved changes. Save before publishing.' : `Saved revision ${baseline.definitionRevision}.`}</p><button disabled={dirty || saving || busy || needsCheck} onClick={publishDraft}>Publish survey</button>
    {needsCheck && <section><p>Your local edits are retained. Check the persisted draft before choosing to discard or reapply them. Removed questions will be recreated with new identifiers only after you explicitly reapply and save.</p><button disabled={checking || saving} onClick={() => void checkPersisted()}>Check persisted draft</button>
      {persisted && <section aria-label="Persisted draft"><h3>Persisted draft</h3><p>{persisted.title} · {persisted.status} · Revision {persisted.definitionRevision}</p><Questionnaire survey={persisted}/><button disabled={checking || busy} type="button" onClick={() => acceptPersisted(false)}>Use persisted draft</button>{persisted.status === 'DRAFT' && <button disabled={checking || busy} type="button" onClick={() => acceptPersisted(true)}>Reapply my edits to revision {persisted.definitionRevision}</button>}</section>}
    </section>}</>;
}
function ResponseForm({ survey, api, navigationBlocked, refreshSurvey }: {
    survey: Survey;
    api: Api;
    navigationBlocked: (value: boolean) => void;
    refreshSurvey: () => Promise<Survey>;
}) {
    const [submission, setSubmission] = useState<Submission | null>(null), [values, setValues] = useState<Record<string, string | number>>({}), [error, setError] = useState(''), [busy, setBusy] = useState(false), [unknownOutcome, setUnknownOutcome] = useState(false), [checking, setChecking] = useState(false);
    const formId = useId(), confirmation = useRef<HTMLHeadingElement>(null), focusConfirmation = useRef(false);
    const [validation, setValidation] = useState(false), [errorAttempt, setErrorAttempt] = useState(0);
    const [savedStatusChecked, setSavedStatusChecked] = useState(false);
    const target = (index: number) => `${formId}-${survey.questions[index]!.id}-${survey.questions[index]!.type === 'RATING' ? 'rating-1' : 'text'}`;
    const totalTarget = formId + '-written-total';
    const fields = validation ? responseFieldIssues(survey.questions, values, target, totalTarget) : [];
    useLayoutEffect(() => { if (submission?.submitted && focusConfirmation.current) { confirmation.current?.focus(); focusConfirmation.current = false; } }, [submission?.submitted]);
    const lifecycleNeedsCheck = useRef(false);
    useEffect(() => { navigationBlocked(busy || unknownOutcome || checking || Object.keys(values).length > 0); return () => navigationBlocked(false); }, [busy, unknownOutcome, checking, values, navigationBlocked]);
    useEffect(() => { let active = true; api<Submission>(`/api/surveys/${survey.id}/my-submission`).then(v => { if (active)
        setSubmission(v); }).catch(e => { if (active)
        setError(reason(e)); }); return () => { active = false; }; }, [api, survey.id]);
    async function recoverSubmission() {
        let latest: Survey | undefined;
        if (lifecycleNeedsCheck.current) {
            latest = await refreshSurvey();
            lifecycleNeedsCheck.current = false;
        }
        const stored = await api<Submission>(`/api/surveys/${survey.id}/my-submission`);
        if (stored.submitted && !submission?.submitted) focusConfirmation.current = true;
        setSubmission(stored); setUnknownOutcome(false);
        if (stored.submitted || latest?.status === 'CLOSED' || survey.status === 'CLOSED') setValues({});
    }
    async function checkSaved() {
        if (busy || checking) return;
        setSavedStatusChecked(false);
        setChecking(true); setError(''); setValidation(false);
        try {
            await recoverSubmission();
            setSavedStatusChecked(true);
        } catch (e) { setError(formReason(e)); setErrorAttempt(n => n + 1); }
        finally { setChecking(false); }
    }
    async function submit(e: FormEvent) {
        e.preventDefault();
        if (busy || checking || unknownOutcome)
            return;
        setSavedStatusChecked(false);
        setBusy(true);
        setError(''); setValidation(false);
        try {
            const result = await api<Submission>(`/api/surveys/${survey.id}/responses`, 'POST', { answers: Object.entries(values).map(([questionId, value]) => ({ questionId, value })) });
            if (result.submitted) focusConfirmation.current = true;
            setSubmission(result);
            setUnknownOutcome(false);
            setValues({});
        }
        catch (e) {
            setError(formReason(e)); setErrorAttempt(n => n + 1);
            if (e instanceof ApiError && e.status === 422 && responseFieldIssues(survey.questions, values, target, totalTarget).length) setValidation(true);
            if (e instanceof ApiError && e.status === 409 && e.code === 'INVALID_STATE')
                lifecycleNeedsCheck.current = true;
            if (!(e instanceof ApiError) || e.status >= 500 || e.status === 409) {
                setUnknownOutcome(true);
                try {
                    await recoverSubmission();
                }
                catch { /* retain inputs, no automatic resend */ }
            }
        }
        finally {
            setBusy(false);
        }
    }
    if (!submission)
        return <><ErrorBox message={error}/><p>Checking your submission…</p><button disabled={checking} onClick={() => void checkSaved()}>Check saved status</button></>;
    if (submission.submitted)
        return <section><h3 ref={confirmation} tabIndex={-1}>Submission received</h3><p>{survey.mode === 'ANONYMOUS' ? 'Your participation is saved. Anonymous answers cannot be reopened.' : 'Your saved answers are read-only.'}</p>{survey.mode === 'IDENTIFIED' && submission.answers?.map(a => <div className="answer" key={a.questionId}><strong>{survey.questions.find(q => q.id === a.questionId)?.prompt}</strong><p className="prewrap">{survey.questions.find(q => q.id === a.questionId)?.options?.find(option => option.id === a.value)?.label ?? a.value}</p></div>)}</section>;
    if (survey.status === 'CLOSED')
        return <><ErrorBox message={error}/><p>{unknownOutcome ? 'This survey is closed. Check saved status to confirm whether your submission was recorded.' : 'This survey is closed. No submission was recorded for your account.'}</p>{unknownOutcome && <button disabled={busy || checking} onClick={() => void checkSaved()}>Check saved status</button>}</>;
    return <form onSubmit={e => void submit(e)}><ErrorBox message={validation && !fields.length ? '' : error} fields={fields} focusKey={errorAttempt}/>{unknownOutcome && <p role="status">Submission outcome unknown. Check saved status before trying again.</p>}<fieldset disabled={busy || checking || unknownOutcome}><legend className="sr-only">Feedback answers</legend>{survey.questions.map((q, index) => <fieldset key={q.id!} {...fieldAttributes(target(index), fields)}><legend>{q.prompt}{q.required ? ' (required)' : ' (optional)'}</legend>{q.type === 'RATING' ? <><p>1: {q.ratingScale?.minLabel} · 5: {q.ratingScale?.maxLabel}</p><p>{q.ratingScale?.interpretation}</p><div className="ratings">{[1, 2, 3, 4, 5].map(score => <label key={score}><input id={`${formId}-${q.id}-rating-${score}`} {...fieldAttributes(target(index), fields)} type="radio" name={q.id!} value={score} checked={values[q.id!] === score} onChange={() => setValues(v => ({ ...v, [q.id!]: score }))}/>{score}</label>)}</div>{!q.required && <button type="button" onClick={() => setValues(v => { const next = { ...v }; delete next[q.id!]; return next; })}>Clear answer for {q.prompt}</button>}</> : q.type === 'SINGLE_CHOICE' ? <><div className="ratings">{q.options?.map(option => <label key={option.id}>
        <input type="radio" name={q.id!} {...fieldAttributes(target(index), fields)} value={option.id!}
          checked={values[q.id!] === option.id} onChange={() => setValues(v => ({ ...v, [q.id!]: option.id! }))}/>{option.label}</label>)}</div>
        {!q.required && <button type="button" onClick={() => setValues(v => {
          const next = { ...v }; delete next[q.id!]; return next;
        })}>Clear answer for {q.prompt}</button>}
      </> : <><label>Written answer for {q.prompt}<textarea id={target(index)} {...fieldAttributes(target(index), fields)} value={values[q.id!] ?? ''} onChange={e => setValues(v => ({ ...v, [q.id!]: e.target.value }))}/></label><small>{[...String(values[q.id!] ?? '')].length}/{writtenAnswerLimit} characters</small></>}<FieldError id={target(index)} fields={fields}/></fieldset>)}</fieldset>
      {survey.questions.some(question => question.type === 'TEXT') && <>
        <p id={totalTarget} tabIndex={-1} {...fieldAttributes(totalTarget, fields)}>
          Written answers total: {writtenAnswerTotal(survey.questions, values)}/{writtenSubmissionLimit} characters
        </p>
        <FieldError id={totalTarget} fields={fields}/>
      </>}
      <button disabled={busy || checking || unknownOutcome}>{busy ? 'Submitting…' : 'Submit feedback'}</button><button type="button" className="secondary" disabled={busy || checking} onClick={() => void checkSaved()}>Check saved status</button>
      <div role="status">{savedStatusChecked && 'No submission was recorded for your account.'}</div>
    </form>;
}
type NoteStatus = 'PLANNED' | 'APPLIED';
type NoteFields = { issueSummary: string; plannedAction: string; status: NoteStatus };
type ImprovementNote = NoteFields & {
    revision: number;
    createdAt: string;
    updatedAt: string;
    appliedAt: string | null;
};
const blankNote: NoteFields = { issueSummary: '', plannedAction: '', status: 'PLANNED' };

function ImprovementNoteEditor({ id, api, blocked }: { id: string; api: Api; blocked: (value: boolean) => void }) {
    const [note, setNote] = useState<ImprovementNote | null | undefined>(undefined);
    const [fields, setFields] = useState(blankNote);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [reloadRequired, setReloadRequired] = useState(false);
    const path = `/api/surveys/${id}/note`;
    const savedFields = note ?? blankNote;
    const changed = fields.issueSummary !== savedFields.issueSummary || fields.plannedAction !== savedFields.plannedAction || fields.status !== savedFields.status;
    useEffect(() => {
        blocked(changed || busy || reloadRequired);
        return () => blocked(false);
    }, [blocked, changed, busy, reloadRequired]);

    function accept(saved: ImprovementNote | null) {
        setNote(saved);
        setFields(saved ?? blankNote);
        setReloadRequired(false);
    }

    useEffect(() => {
        let current = true;
        api<ImprovementNote | null>(path).then(saved => {
            if (current) accept(saved);
        }).catch(error => { if (current) setError(reason(error)); });
        return () => { current = false; };
    }, [api, path]);

    async function reload() {
        setBusy(true);
        setError('');
        try { accept(await api<ImprovementNote | null>(path)); }
        catch (error) { setError(reason(error)); }
        finally { setBusy(false); }
    }

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy || reloadRequired || note === undefined || !changed) return;
        setBusy(true);
        setError('');
        const { issueSummary, plannedAction, status } = fields;
        const text = { issueSummary, plannedAction };
        try {
            accept(await api<ImprovementNote>(path, note ? 'PATCH' : 'POST',
                note ? { ...text, status, expectedRevision: note.revision } : text));
        } catch (error) {
            setError(reason(error));
            setReloadRequired(!(error instanceof ApiError) || error.status === 409 || error.status >= 500);
        } finally { setBusy(false); }
    }

    return <section className="result" aria-label="Private improvement note">
        <h3>Private improvement note</h3>
        <ErrorBox message={error}/>
        {note === undefined && !error && <p role="status">Loading private note…</p>}
        {(reloadRequired || (note === undefined && error)) &&
            <button className="secondary" disabled={busy} onClick={() => void reload()}>Reload saved note</button>}
        {note !== undefined && <form onSubmit={event => void save(event)}>
            <fieldset disabled={busy || reloadRequired}>
                <legend>Issue and action</legend>
                <p>Enter 1–2,000 characters in each field.</p>
                <label>Issue summary<textarea required value={fields.issueSummary}
                    onChange={event => setFields({ ...fields, issueSummary: event.target.value })}/></label>
                <label>Planned action<textarea required value={fields.plannedAction}
                    onChange={event => setFields({ ...fields, plannedAction: event.target.value })}/></label>
                {note && <label>Note status<select value={fields.status}
                    onChange={event => setFields({ ...fields, status: event.target.value === 'APPLIED' ? 'APPLIED' : 'PLANNED' })}>
                    <option value="PLANNED">Planned</option><option value="APPLIED">Applied</option>
                </select></label>}
                <button disabled={!changed}>Save private note</button>
            </fieldset>
        </form>}
        {note && <p role="status">Saved revision {note.revision}. Updated {new Date(note.updatedAt).toLocaleString()}.
            {note.appliedAt && ` Applied ${new Date(note.appliedAt).toLocaleString()}.`}</p>}
    </section>;
}

function ResultsView({ id, api, anonymous, noteBlocked }: {
    id: string;
    api: Api;
    anonymous: boolean;
    noteBlocked: (value: boolean) => void;
}) {
    const [data, setData] = useState<Results | null>(null), [error, setError] = useState(''), [refresh, setRefresh] = useState(0);
    const [canOpenNote, setCanOpenNote] = useState(false);
    const [downloadState, setDownloadState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
    async function download() {
        setDownloadState('loading');
        try {
            const file = await api<Blob>(`/api/surveys/${id}/results.csv`, 'GET', undefined, 'csv');
            const url = URL.createObjectURL(file);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'survey-results.csv';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setDownloadState('ready');
        } catch {
            setDownloadState('failed');
        }
    }
    useEffect(() => { let active = true; setData(null); api<Results>(`/api/surveys/${id}/results`).then(v => { if (active) {
        setData(v);
        setCanOpenNote(Boolean(v.questions && (!anonymous || v.questions.some(question => question.answeredCount !== undefined))));
    } }).catch(e => { if (active)
        setError(reason(e)); }); return () => { active = false; }; }, [id, api, refresh, anonymous]);
    return <section><h3>Feedback summary</h3><ErrorBox message={error}/><button className="secondary" onClick={() => { setError(''); setRefresh(r => r + 1); }}>Refresh results</button>{data?.questions && <>
        <button className="secondary" disabled={downloadState === 'loading'} onClick={() => void download()}>Download CSV</button>
        <p role="status">{downloadState === 'failed' ? 'CSV download failed. Check your session and try again.'
            : downloadState === 'ready' ? 'CSV download started.' : downloadState === 'loading' ? 'Preparing CSV…' : ''}</p>
    </>}{!data && !error && <p>Loading results…</p>}{data && <><p>Responses: <strong>{data.responseCount}</strong></p>{!data.questions && <p>{anonymous ? 'Eligible aggregate results become available after closing.' : 'Scores and written feedback become available after closing.'}</p>}{data.questions?.map(q => <section className="result" key={q.questionId}><h4>{q.prompt}</h4>{q.suppressed ? <p>Not enough anonymous data.</p> : q.type === 'RATING' ? <><p>Mean: <strong>{q.mean ?? 'No answers'}</strong> · Answered: {q.answeredCount}</p><p>1: {q.ratingScale?.minLabel} · 5: {q.ratingScale?.maxLabel}</p><p>{q.ratingScale?.interpretation}</p><table><caption>Score distribution for {q.prompt}</caption><thead><tr><th scope="col">Score</th><th scope="col">Responses</th><th scope="col">Distribution</th></tr></thead><tbody>{q.distribution?.map(b => <tr key={b.score}><th scope="row">{b.score}</th><td>{b.count}</td><td><div className="bar" style={{ width: `${Math.max(0, b.count / Math.max(1, q.answeredCount ?? 0) * 100)}%` }} aria-hidden="true"/></td></tr>)}</tbody></table></> : q.type === 'SINGLE_CHOICE' ? <>
      <p>Answered: {q.answeredCount}</p>
      <table><caption>Option distribution for {q.prompt}</caption><thead><tr><th scope="col">Option</th><th scope="col">Responses</th></tr></thead>
        <tbody>{q.distribution?.map(bin => <tr key={bin.optionId}><th scope="row">{bin.label}</th><td>{bin.count}</td></tr>)}</tbody></table>
    </> : q.comments?.length ? <ul>{q.comments.map((text, index) => <li className="prewrap" key={index}>{text}</li>)}</ul> : <p>No written feedback.</p>}</section>)}</>}
    {canOpenNote && <ImprovementNoteEditor id={id} api={api} blocked={noteBlocked}/>}</section>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
