import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, CheckCircle2, Clock3, Eye, LockKeyhole, RefreshCcw, Send, ShieldCheck, TriangleAlert, WalletCards } from 'lucide-react';
import { toast } from 'sonner';

import { salaryIntegrationApi } from '@/services/api';
import { getDefaultAssessmentMonth } from '@/lib/assessmentMonth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface PayrollReviewItem {
  employee_name: string;
  sent_at?: string | null;
  last_send_attempt_at?: string | null;
  sent_status?: 'sent' | 'failed' | string | null;
  send_reason?: string | null;
  wecom_user_id?: string | null;
  viewed_at?: string | null;
  review_status: 'pending' | 'viewed' | 'disputed' | 'resolved';
  gross_salary?: string | number | null;
  net_salary?: string | number | null;
  performance_status?: string | null;
  latest_dispute?: { created_at?: string; dispute_reason?: string; is_resolved?: boolean } | null;
}

interface PayrollReviewData {
  period: string;
  batch?: { id: number; version?: number; created_at?: string } | null;
  attendance_confirmation?: {
    confirmed?: boolean;
    confirmed_at?: string;
    confirmed_by?: string;
    note?: string;
  } | null;
  review_deadline?: string | null;
  deadline_overdue?: boolean;
  final_lock?: {
    locked?: boolean;
    locked_at?: string;
    locked_by?: string;
    note?: string;
    batch_id?: number;
    batch_version?: number;
    warnings?: string[];
  } | null;
  final_release_check?: {
    checked_at?: string;
    checked_by?: string;
    passed?: boolean;
    blockers?: string[];
    warnings?: string[];
  } | null;
  summary: {
    employee_count: number;
    attendance_record_count: number;
    viewed_count: number;
    sent_count: number;
    failed_send_count: number;
    open_dispute_count: number;
    resolved_dispute_count: number;
    pending_review_count: number;
    overdue_unviewed_count: number;
    ready_to_finalize?: boolean;
  };
  items: PayrollReviewItem[];
  next_actions?: string[];
}

const formatDate = (value?: string | null) => {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
};

const toDatetimeLocalValue = (value?: string | null) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const formatMoney = (value?: string | number | null) => {
  if (value === undefined || value === null || value === '') return '-';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  return numeric.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const statusBadge = (item: PayrollReviewItem) => {
  if (item.review_status === 'disputed') return <Badge className="bg-amber-100 text-amber-700">有异议</Badge>;
  if (item.review_status === 'resolved') return <Badge className="bg-blue-100 text-blue-700">异议已处理</Badge>;
  if (item.review_status === 'viewed') return <Badge className="bg-emerald-100 text-emerald-700">已查看</Badge>;
  return <Badge variant="secondary">待查看</Badge>;
};

export default function PayrollReview() {
  const [period, setPeriod] = useState(getDefaultAssessmentMonth());
  const [data, setData] = useState<PayrollReviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [savingDeadline, setSavingDeadline] = useState(false);
  const [locking, setLocking] = useState(false);
  const [checkingRelease, setCheckingRelease] = useState(false);
  const [note, setNote] = useState('');
  const [lockNote, setLockNote] = useState('');
  const [deadline, setDeadline] = useState('');
  const [query, setQuery] = useState('');

  const loadData = () => {
    setLoading(true);
    salaryIntegrationApi.getPayrollReviewWorkbench({ period })
      .then((response) => {
        if (!response.success) throw new Error(response.message || '工资核对工作台加载失败');
        const nextData = response.data || null;
        setData(nextData);
        setDeadline(toDatetimeLocalValue(nextData?.review_deadline));
      })
      .catch((error) => {
        setData(null);
        toast.error(error?.message || '工资核对工作台加载失败');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [period]);

  const filteredItems = useMemo(() => {
    const keyword = query.trim();
    if (!keyword) return data?.items || [];
    return (data?.items || []).filter((item) => (
      item.employee_name.includes(keyword) ||
      String(item.performance_status || '').includes(keyword) ||
      String(item.send_reason || '').includes(keyword) ||
      String(item.latest_dispute?.dispute_reason || '').includes(keyword)
    ));
  }, [data, query]);

  const confirmAttendance = async () => {
    setConfirming(true);
    try {
      const response = await salaryIntegrationApi.confirmPayrollAttendance({ period, note });
      if (!response.success) throw new Error(response.message || '确认失败');
      setData(response.data || null);
      setNote('');
      toast.success('已记录考勤核算确认');
    } catch (error: any) {
      toast.error(error?.message || '确认失败');
    } finally {
      setConfirming(false);
    }
  };

  const saveDeadline = async () => {
    if (!deadline) {
      toast.error('请先选择截止时间');
      return;
    }
    setSavingDeadline(true);
    try {
      const response = await salaryIntegrationApi.setPayrollReviewDeadline({
        period,
        deadline: new Date(deadline).toISOString(),
      });
      if (!response.success) throw new Error(response.message || '设置失败');
      setData(response.data || null);
      toast.success('已设置工资核对截止时间');
    } catch (error: any) {
      toast.error(error?.message || '设置失败');
    } finally {
      setSavingDeadline(false);
    }
  };

  const sendReminders = async (resendMode: 'unsent' | 'failed' | 'unviewed' = 'unsent') => {
    if (!confirmed) {
      toast.error('请先确认考勤核算');
      return;
    }
    setSending(true);
    try {
      const response = await salaryIntegrationApi.sendPayrollReviewReminders({ period, resendMode });
      if (!response.success) throw new Error(response.message || '发送失败');
      toast.success(response.message || '已发送工资核对提醒');
      loadData();
    } catch (error: any) {
      toast.error(error?.message || '发送失败');
    } finally {
      setSending(false);
    }
  };

  const lockFinal = async () => {
    setLocking(true);
    try {
      const response = await salaryIntegrationApi.lockPayrollReviewFinal({ period, note: lockNote });
      if (!response.success) throw new Error(response.message || '定稿锁定失败');
      setData(response.data || null);
      setLockNote('');
      toast.success('工资核对已定稿锁定');
    } catch (error: any) {
      toast.error(error?.message || '定稿锁定失败');
      if (error?.data) setData(error.data);
    } finally {
      setLocking(false);
    }
  };

  const checkFinalRelease = async () => {
    setCheckingRelease(true);
    try {
      const response = await salaryIntegrationApi.checkPayrollFinalRelease({ period });
      if (!response.success) throw new Error(response.message || '最终发放校验未通过');
      setData(response.data || null);
      toast.success('最终发放校验通过');
    } catch (error: any) {
      toast.error(error?.message || '最终发放校验未通过');
      if (error?.data) setData(error.data);
    } finally {
      setCheckingRelease(false);
    }
  };

  const summary = data?.summary || {
    employee_count: 0,
    attendance_record_count: 0,
    viewed_count: 0,
    sent_count: 0,
    failed_send_count: 0,
    open_dispute_count: 0,
    resolved_dispute_count: 0,
    pending_review_count: 0,
    overdue_unviewed_count: 0,
    ready_to_finalize: false,
  };
  const confirmed = Boolean(data?.attendance_confirmation?.confirmed);
  const readyToFinalize = Boolean(summary.ready_to_finalize);
  const finalLocked = Boolean(data?.final_lock?.locked);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">工资核对</h1>
          <p className="mt-1 text-sm text-gray-500">先确认考勤、餐补、加班核算，再推进员工逐人核对。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="month" value={period} onChange={(event) => setPeriod(event.target.value)} className="w-40" />
          <Button variant="outline" onClick={loadData} disabled={loading}>
            <RefreshCcw className="h-4 w-4" />
            刷新
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <WalletCards className="h-5 w-5 text-blue-600" />
            <div>
              <p className="text-xs text-gray-500">工资批次</p>
              <p className="text-lg font-semibold text-gray-900">{data?.batch ? `v${data.batch.version || '-'}` : '暂无'}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <ShieldCheck className={confirmed ? 'h-5 w-5 text-emerald-600' : 'h-5 w-5 text-amber-600'} />
            <div>
              <p className="text-xs text-gray-500">考勤核算</p>
              <p className="text-lg font-semibold text-gray-900">{confirmed ? '已确认' : '待确认'}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <Eye className="h-5 w-5 text-emerald-600" />
            <div>
              <p className="text-xs text-gray-500">员工已查看</p>
              <p className="text-lg font-semibold text-gray-900">{summary.viewed_count}/{summary.employee_count}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <TriangleAlert className={data?.deadline_overdue ? 'h-5 w-5 text-red-600' : 'h-5 w-5 text-amber-600'} />
            <div>
              <p className="text-xs text-gray-500">异议 / 失败 / 逾期未看</p>
              <p className="text-lg font-semibold text-gray-900">{summary.open_dispute_count} / {summary.failed_send_count} / {summary.overdue_unviewed_count}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">流程节点</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-md border border-gray-100 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                {confirmed ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Clock3 className="h-4 w-4 text-amber-600" />}
                旷敏确认考勤核算
              </div>
              <p className="mt-2 text-xs text-gray-500">
                {confirmed
                  ? `${data?.attendance_confirmation?.confirmed_by || '-'} · ${formatDate(data?.attendance_confirmation?.confirmed_at)}`
                  : '确认后才能推进员工核对发送。'}
              </p>
            </div>
            <div className="rounded-md border border-gray-100 p-3">
              <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                <Send className="h-4 w-4 text-blue-600" />
                员工核对发送
              </div>
              <p className="mt-2 text-xs text-gray-500">已发送 {summary.sent_count} 人；确认后可手动触发企微逐人发送。</p>
            </div>
            <div className={readyToFinalize ? 'rounded-md border border-emerald-100 bg-emerald-50 p-3' : 'rounded-md border border-gray-100 p-3'}>
              <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                <Eye className="h-4 w-4 text-emerald-600" />
                定稿前检查
              </div>
              <p className="mt-2 text-xs text-gray-500">
                {readyToFinalize
                  ? '发送无失败且无待处理异议，可进入工资定稿锁定。'
                  : `待查看 ${summary.pending_review_count} 人，发送失败 ${summary.failed_send_count} 人，待处理异议 ${summary.open_dispute_count} 条。`}
              </p>
            </div>
          </div>

          {!confirmed && data?.batch && !finalLocked && (
            <div className="space-y-2 rounded-md border border-amber-100 bg-amber-50 p-3">
              <Textarea
                value={note}
                onChange={(event) => setNote(event.target.value.slice(0, 500))}
                placeholder="确认说明，例如：旷敏已核对考勤、餐补、加班时间，允许发起员工核对。"
              />
              <div className="flex justify-end">
                <Button onClick={confirmAttendance} disabled={confirming}>
                  {confirming ? '确认中...' : '确认考勤核算'}
                </Button>
              </div>
            </div>
          )}

          {confirmed && data?.batch && !finalLocked && (
            <div className="flex flex-col gap-2 rounded-md border border-blue-100 bg-blue-50 p-3 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-sm font-medium text-blue-900">员工工资核对提醒</p>
                <p className="mt-1 text-xs text-blue-700">通过企业微信逐人发送工资核对入口；默认只发送尚未发送过的员工。</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => sendReminders('unviewed')} disabled={sending || summary.pending_review_count === 0}>
                  <CalendarClock className="h-4 w-4" />
                  {sending ? '发送中...' : '催未查看'}
                </Button>
                <Button onClick={() => sendReminders('failed')} disabled={sending || summary.failed_send_count === 0}>
                  <RefreshCcw className="h-4 w-4" />
                  {sending ? '发送中...' : '重发失败'}
                </Button>
                <Button onClick={() => sendReminders('unsent')} disabled={sending || summary.employee_count === 0 || summary.sent_count >= summary.employee_count}>
                  <Send className="h-4 w-4" />
                  {sending ? '发送中...' : '发送员工核对提醒'}
                </Button>
              </div>
            </div>
          )}

          {data?.batch && (
            <div className="flex flex-col gap-2 rounded-md border border-gray-100 p-3 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-sm font-medium text-gray-900">核对截止时间</p>
                <p className={data.deadline_overdue ? 'mt-1 text-xs text-red-600' : 'mt-1 text-xs text-gray-500'}>
                  {data.review_deadline ? `${formatDate(data.review_deadline)}${data.deadline_overdue ? ' · 已逾期' : ''}` : '暂未设置'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Input type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} className="w-56" />
                <Button variant="outline" onClick={saveDeadline} disabled={savingDeadline || finalLocked}>
                  {savingDeadline ? '保存中...' : '设置截止时间'}
                </Button>
              </div>
            </div>
          )}

          {data?.batch && (
            <div className={finalLocked ? 'rounded-md border border-emerald-100 bg-emerald-50 p-3' : 'rounded-md border border-gray-100 p-3'}>
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div>
                  <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                    <LockKeyhole className={finalLocked ? 'h-4 w-4 text-emerald-600' : 'h-4 w-4 text-gray-500'} />
                    定稿锁定 / 最终发放校验
                  </div>
                  <p className="mt-1 text-xs text-gray-600">
                    {finalLocked
                      ? `已锁定：${data.final_lock?.locked_by || '-'} · ${formatDate(data.final_lock?.locked_at)}`
                      : '锁定后不能再改核对截止、重发提醒或重复确认考勤；发放前再做一次最终校验。'}
                  </p>
                  {data.final_release_check && (
                    <p className={data.final_release_check.passed ? 'mt-1 text-xs text-emerald-700' : 'mt-1 text-xs text-amber-700'}>
                      最近校验：{data.final_release_check.passed ? '通过' : '未通过'} · {formatDate(data.final_release_check.checked_at)}
                    </p>
                  )}
                </div>
                <div className="flex flex-col gap-2 md:min-w-[360px]">
                  {!finalLocked && (
                    <Textarea
                      value={lockNote}
                      onChange={(event) => setLockNote(event.target.value.slice(0, 500))}
                      placeholder="锁定说明，例如：工资核对结束，无待处理异议，进入最终发放前校验。"
                      className="min-h-[72px]"
                    />
                  )}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button onClick={lockFinal} disabled={locking || !readyToFinalize || finalLocked}>
                      <LockKeyhole className="h-4 w-4" />
                      {locking ? '锁定中...' : finalLocked ? '已锁定' : '定稿锁定'}
                    </Button>
                    <Button variant="outline" onClick={checkFinalRelease} disabled={checkingRelease || !finalLocked}>
                      <CheckCircle2 className="h-4 w-4" />
                      {checkingRelease ? '校验中...' : '最终发放校验'}
                    </Button>
                  </div>
                </div>
              </div>
              {data.final_release_check?.blockers?.length ? (
                <div className="mt-3 space-y-1 text-xs text-amber-700">
                  {data.final_release_check.blockers.map((item) => <p key={item}>- {item}</p>)}
                </div>
              ) : null}
              {data.final_release_check?.warnings?.length ? (
                <div className="mt-3 space-y-1 text-xs text-gray-600">
                  {data.final_release_check.warnings.map((item) => <p key={item}>- {item}</p>)}
                </div>
              ) : null}
            </div>
          )}

          {data?.next_actions?.length ? (
            <div className="flex flex-wrap gap-2">
              {data.next_actions.map((item) => <Badge key={item} variant="outline">{item}</Badge>)}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-3 pb-3 md:flex-row md:items-center md:justify-between">
          <CardTitle className="text-lg">员工核对明细</CardTitle>
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索姓名、绩效状态、异议内容" className="w-full md:w-72" />
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>员工</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>发送</TableHead>
                <TableHead>已查看</TableHead>
                <TableHead>税前</TableHead>
                <TableHead>实发</TableHead>
                <TableHead>绩效状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={7} className="text-gray-500">正在加载...</TableCell></TableRow>
              ) : filteredItems.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="text-gray-500">暂无员工核对明细。</TableCell></TableRow>
              ) : filteredItems.map((item) => (
                <TableRow key={item.employee_name}>
                  <TableCell className="font-medium text-gray-900">{item.employee_name}</TableCell>
                  <TableCell>{statusBadge(item)}</TableCell>
                  <TableCell className="max-w-[220px] whitespace-normal">
                    {item.sent_status === 'failed' ? (
                      <span className="text-amber-700">失败：{item.send_reason || '-'}</span>
                    ) : item.sent_at ? (
                      <span className="text-emerald-700">已发 {formatDate(item.sent_at)}</span>
                    ) : (
                      <span className="text-gray-500">未发</span>
                    )}
                  </TableCell>
                  <TableCell>{formatDate(item.viewed_at)}</TableCell>
                  <TableCell>{formatMoney(item.gross_salary)}</TableCell>
                  <TableCell>{formatMoney(item.net_salary)}</TableCell>
                  <TableCell className="max-w-[240px] whitespace-normal text-gray-600">{item.performance_status || '-'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
