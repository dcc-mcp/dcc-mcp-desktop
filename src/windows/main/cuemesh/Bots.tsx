import { useEffect, useState, type FormEvent } from 'react';
import { errorMessage, field, primary, read, secondary, type Agent, type Bot, type BotConfig,
  type BotSchedule, type CalendarSchedule, type Connection, type ScheduleConfig, type DccInstance, type Run } from './client';

interface Workflow { id: string; name: string; app: string; example_input?: Record<string, unknown> }

const blank = (): BotConfig => ({
  name: '', agent_id: '', workflow_id: '', instance_id: '', enabled: false, input: {},
});
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const defaultCalendar = (): CalendarSchedule => ({
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  local_time: '09:00',
  weekdays: [1, 2, 3, 4, 5],
});

const localDate = (seconds: number) => {
  const date = new Date(seconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
};

export default function CueMeshBots({ connection, agents, instances, onRun }: {
  connection: Connection; agents: Agent[]; instances: DccInstance[]; onRun: (id: string) => void;
}) {
  const [bots, setBots] = useState<Bot[]>([]);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [bot, setBot] = useState<Bot>();
  const [config, setConfig] = useState<BotConfig>(blank);
  const [input, setInput] = useState('{}');
  const [schedules, setSchedules] = useState<BotSchedule[]>([]);
  const [schedule, setSchedule] = useState<BotSchedule>();
  const [time, setTime] = useState(() => localDate(Date.now() / 1000 + 60));
  const [interval, setIntervalSeconds] = useState(86_400);
  const [calendarMode, setCalendarMode] = useState(false);
  const [calendar, setCalendar] = useState(defaultCalendar);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const targets = instances.filter(({ app }) => app === workflows.find(({ id }) => id === config.workflow_id)?.app);

  useEffect(() => {
    let active = true;
    void Promise.all([
      read<{ bots: Bot[] }>(connection, { kind: 'bots' }),
      read<{ workflows: Workflow[] }>(connection, { kind: 'team_workflows' }),
    ]).then(([profiles, catalog]) => {
      if (!active) return;
      setBots(profiles.bots);
      setWorkflows(catalog.workflows);
    }).catch((cause: unknown) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [connection]);

  const botId = bot?.id;
  const activeSchedule = schedules.find(({ id }) => id === schedule?.id);
  useEffect(() => {
    if (!botId) return;
    const id = botId;
    let active = true;
    async function refresh() {
      try {
        const result = await read<{ schedules: BotSchedule[] }>(connection, { kind: 'bot_schedules', id });
        if (active) setSchedules(result.schedules);
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [botId, connection]);

  function selectSchedule(saved?: BotSchedule) {
    setSchedule(saved);
    setTime(localDate(saved?.config.start_at_unix ?? Date.now() / 1000 + 60));
    setIntervalSeconds(saved?.config.interval_seconds ?? 86_400);
    setCalendarMode(Boolean(saved?.config.calendar));
    setCalendar(saved?.config.calendar ?? defaultCalendar());
    setEnabled(saved?.config.enabled ?? false);
  }

  function selectBot(saved?: Bot) {
    setBot(saved);
    setConfig(saved?.config ?? blank());
    setInput(JSON.stringify(saved?.config.input ?? {}, null, 2));
    setSchedules([]);
    selectSchedule();
    setError('');
  }

  async function mutate(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void mutate(async () => {
      const data: unknown = JSON.parse(input);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('工作流输入必须是 JSON 对象。');
      const saved = await read<Bot>(connection, {
        kind: 'save_bot', id: bot?.id ?? crypto.randomUUID(), revision: bot?.revision ?? 0,
        config: { ...config, input: data as Record<string, unknown> },
      });
      setBots((items) => [...items.filter(({ id }) => id !== saved.id), saved]);
      setBot(saved);
      setConfig(saved.config);
    });
  }

  function saveSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!botId) return;
    void mutate(async () => {
      const start = Date.parse(time) / 1000;
      if (calendarMode && !calendar.weekdays.length) throw new Error('至少选择一个星期几。');
      if (!calendarMode && !Number.isFinite(start)) throw new Error('请选择有效的开始时间。');
      const scheduleConfig: ScheduleConfig = calendarMode
        ? { calendar: { ...calendar, local_time: calendar.local_time.length === 5
          ? calendar.local_time + ':00' : calendar.local_time }, enabled }
        : { interval_seconds: interval, start_at_unix: start, enabled };
      const saved = await read<BotSchedule>(connection, {
        kind: 'save_bot_schedule', id: botId, schedule_id: schedule?.id ?? crypto.randomUUID(),
        revision: schedule?.revision ?? 0, config: scheduleConfig,
      });
      setSchedules((items) => [...items.filter(({ id }) => id !== saved.id), saved]);
      selectSchedule(saved);
    });
  }

  return <section className="cm-team" aria-label="Bot 配置">
    {error && <p className="cm-error" role="alert">{error}</p>}
    {loading ? <p role="status">正在读取 Bot 配置…</p> : <>
      <label>Bot<select className={field} value={bot?.id ?? ''} disabled={busy}
        onChange={({ target }) => selectBot(bots.find(({ id }) => id === target.value))}>
        <option value="">新建 Bot</option>
        {bots.map((item) => <option key={item.id} value={item.id}>{item.config.name}</option>)}
      </select></label>
      <form className="cm-team-form" onSubmit={save}>
        <label>名称<input className={field} value={config.name} required maxLength={100}
          onChange={({ target }) => setConfig({ ...config, name: target.value })} /></label>
        <label>Agent<select className={field} required value={config.agent_id}
          onChange={({ target }) => setConfig({ ...config, agent_id: target.value })}>
          <option value="">选择 Agent</option>
          {agents.map(({ id, name }) => <option key={id} value={id}>{name || id}</option>)}
        </select></label>
        <label>团队工作流<select className={field} required value={config.workflow_id} onChange={({ target }) => {
          setConfig({ ...config, workflow_id: target.value, instance_id: '' });
          setInput(JSON.stringify(workflows.find(({ id }) => id === target.value)?.example_input ?? {}, null, 2));
        }}>
          <option value="">选择工作流</option>
          {workflows.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label>DCC 目标<select className={field} required value={config.instance_id}
          onChange={({ target }) => setConfig({ ...config, instance_id: target.value })}>
          <option value="">选择实例</option>
          {config.instance_id && !targets.some(({ id }) => id === config.instance_id)
            && <option value={config.instance_id}>已保存的离线实例</option>}
          {targets.map(({ id, label, instance_type, files }) => (
            <option key={id} value={id}>{[label, instance_type, ...(files ?? [])].filter(Boolean).join(' · ')}</option>
          ))}
        </select></label>
        <label>工作流输入<textarea className={field} rows={3} value={input}
          onChange={({ target }) => setInput(target.value)} /></label>
        <div><label className="cm-check"><input type="checkbox" checked={config.enabled}
          onChange={({ target }) => setConfig({ ...config, enabled: target.checked })} />允许定时触发</label></div>
        <div className="cm-run-controls">
          <button type="submit" className={primary} disabled={busy}>保存 Bot</button>
          {bot && <button type="button" className={secondary} disabled={busy} onClick={() => void mutate(async () => {
            const run = await read<Run>(connection, { kind: 'start_bot', id: bot.id, key: crypto.randomUUID() });
            onRun(run.id);
          })}>试跑已保存配置</button>}
        </div>
      </form>
      {bot && <form className="cm-team-form" onSubmit={saveSchedule}>
        <label>定时任务<select className={field} value={schedule?.id ?? ''} disabled={busy}
          onChange={({ target }) => selectSchedule(schedules.find(({ id }) => id === target.value))}>
          <option value="">新建定时任务</option>
          {schedules.map((item) => <option key={item.id} value={item.id}>
            {item.config.calendar ? item.config.calendar.local_time + ' · ' + item.config.calendar.timezone
              : new Date(item.config.start_at_unix * 1000).toLocaleString()} · {item.config.enabled ? '已启用' : '已暂停'}
          </option>)}
        </select></label>
        <label>重复方式<select className={field} value={calendarMode ? 'calendar' : 'interval'}
          onChange={({ target }) => setCalendarMode(target.value === 'calendar')}>
          <option value="interval">固定间隔</option>
          <option value="calendar">按星期和时区</option>
        </select></label>
        {calendarMode ? <>
          <label>时区（IANA）<input className={field} value={calendar.timezone} required
            onChange={({ target }) => setCalendar({ ...calendar, timezone: target.value.trim() })} /></label>
          <label>当地运行时间<input className={field} type="time" step={1} value={calendar.local_time} required
            onChange={({ target }) => setCalendar({ ...calendar, local_time: target.value })} /></label>
          <fieldset><legend>运行日期</legend>{weekdays.map((name, index) => {
            const day = index + 1;
            return <label key={day} className="cm-check"><input type="checkbox" checked={calendar.weekdays.includes(day)}
              onChange={({ target }) => setCalendar({ ...calendar, weekdays: target.checked
                ? [...calendar.weekdays, day] : calendar.weekdays.filter((value) => value !== day) })} />{name}</label>;
          })}</fieldset>
        </> : <>
        <label>首次运行时间<input className={field} type="datetime-local" step={1} required value={time}
          onChange={({ target }) => setTime(target.value)} /></label>
        <label>重复间隔（秒）<input className={field} type="number" min={5} max={31_536_000}
          required value={interval} onChange={({ target }) => setIntervalSeconds(Number(target.value))} /></label>
        </>}
        <div><label className="cm-check"><input type="checkbox" checked={enabled}
          onChange={({ target }) => setEnabled(target.checked)} />启用此定时任务</label></div>
        <div className="cm-run-controls">
          <button type="submit" className={primary} disabled={busy}>保存定时任务</button>
          {activeSchedule?.last_run_id && <button type="button" className={secondary} onClick={() => {
            if (activeSchedule.last_run_id) onRun(activeSchedule.last_run_id);
          }}>查看最近运行</button>}
        </div>
        {activeSchedule?.config.enabled && <p>下次运行 {new Date(activeSchedule.next_run_at_unix * 1000).toLocaleString()}</p>}
        {activeSchedule?.last_error && <p role="status" className="cm-error">{activeSchedule.last_error}</p>}
      </form>}
    </>}
  </section>;
}
