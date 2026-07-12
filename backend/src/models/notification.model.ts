import { query, USE_MEMORY_DB, memoryStore } from '../config/database';
import { v4 as uuidv4 } from 'uuid';

export type NotificationType = 'reminder' | 'deadline' | 'approval' | 'system' | 'freeze';

export interface Notification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  content: string;
  read: boolean;
  readAt?: Date | null;
  link?: string;
  createdAt: Date;
}

export interface CreateNotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  content: string;
  link?: string;
}

export class NotificationModel {
  private static readAtColumnEnsured = false;

  static async ensureReadAtColumn(): Promise<void> {
    if (USE_MEMORY_DB || NotificationModel.readAtColumnEnsured) return;
    await query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_at TIMESTAMP');
    NotificationModel.readAtColumnEnsured = true;
  }

  // 创建通知
  static async create(input: CreateNotificationInput): Promise<Notification> {
    const id = uuidv4();
    
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      const notification: Notification = {
        id,
        userId: input.userId,
        type: input.type,
        title: input.title,
        content: input.content,
        read: false,
        link: input.link,
        createdAt: new Date(),
      };
      memoryStore.notifications.set(id, notification);
      return notification;
    }

    await NotificationModel.ensureReadAtColumn();
    const sql = `
      INSERT INTO notifications (id, user_id, type, title, content, link)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, user_id as "userId", type, title, content, read, read_at as "readAt", link, created_at as "createdAt"
    `;
    
    const results = await query(sql, [
      id,
      input.userId,
      input.type,
      input.title,
      input.content,
      input.link || null,
    ]);
    
    return results[0] as Notification;
  }

  // 批量创建通知
  static async createBatch(inputs: CreateNotificationInput[]): Promise<number> {
    if (inputs.length === 0) return 0;

    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      for (const input of inputs) {
        const id = uuidv4();
        const notification: Notification = {
          id,
          userId: input.userId,
          type: input.type,
          title: input.title,
          content: input.content,
          read: false,
          link: input.link,
          createdAt: new Date(),
        };
        memoryStore.notifications.set(id, notification);
      }
      return inputs.length;
    }

    await NotificationModel.ensureReadAtColumn();
    const params: any[] = [];
    const values = inputs.map((input) => {
      const id = uuidv4();
      params.push(id, input.userId, input.type, input.title, input.content, input.link || null);
      const start = params.length - 5;
      return `($${start}, $${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5})`;
    }).join(',');

    const sql = `
      INSERT INTO notifications (id, user_id, type, title, content, link)
      VALUES ${values}
    `;
    
    await query(sql, params);
    return inputs.length;
  }

  // 获取用户通知列表
  static async findByUserId(userId: string, readStatus?: boolean): Promise<Notification[]> {
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      let filtered = Array.from(memoryStore.notifications.values()).filter(n => n.userId === userId);
      if (readStatus !== undefined) {
        filtered = filtered.filter(n => n.read === readStatus);
      }
      return filtered.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }

    await NotificationModel.ensureReadAtColumn();
    let sql = `
      SELECT 
        id, user_id as "userId", type, title, content, read, read_at as "readAt", link, created_at as "createdAt"
      FROM notifications
      WHERE user_id = $1
    `;
    
    const params: any[] = [userId];
    
    if (readStatus !== undefined) {
      sql += ` AND read = $2`;
      params.push(readStatus);
    }
    
    sql += ` ORDER BY created_at DESC`;
    
    const results = await query(sql, params);
    return results as Notification[];
  }

  // 获取未读数量
  static async getUnreadCount(userId: string): Promise<number> {
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      return Array.from(memoryStore.notifications.values()).filter(n => n.userId === userId && !n.read).length;
    }

    const sql = `
      SELECT COUNT(*) as count
      FROM notifications
      WHERE user_id = $1 AND read = false
    `;
    
    const results = await query(sql, [userId]);
    return parseInt((results[0] as any).count, 10);
  }

  // 标记为已读
  static async markAsRead(id: string, userId: string): Promise<boolean> {
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      const notification = memoryStore.notifications.get(id);
      if (notification && notification.userId === userId) {
        notification.read = true;
        notification.readAt = notification.readAt || new Date();
        memoryStore.notifications.set(id, notification);
        return true;
      }
      return false;
    }

    await NotificationModel.ensureReadAtColumn();
    const sql = `
      UPDATE notifications
      SET read = true, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
      WHERE id = $1 AND user_id = $2
    `;
    
    await query(sql, [id, userId]);
    return true;
  }

  // 全部标记为已读
  static async markAllAsRead(userId: string): Promise<number> {
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      let count = 0;
      for (const [id, notification] of memoryStore.notifications.entries()) {
        if (notification.userId === userId && !notification.read) {
          notification.read = true;
          notification.readAt = notification.readAt || new Date();
          memoryStore.notifications.set(id, notification);
          count++;
        }
      }
      return count;
    }

    await NotificationModel.ensureReadAtColumn();
    const sql = `
      UPDATE notifications
      SET read = true, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
      WHERE user_id = $1 AND read = false
    `;
    
    const result = await query(sql, [userId]);
    return (result as any).rowCount || 0;
  }

  // 根据ID查找通知
  static async findById(id: string): Promise<Notification | null> {
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      return memoryStore.notifications.get(id) || null;
    }

    await NotificationModel.ensureReadAtColumn();
    const sql = `
      SELECT 
        id, user_id as "userId", type, title, content, read, read_at as "readAt", link, created_at as "createdAt"
      FROM notifications
      WHERE id = $1
    `;
    
    const results = await query(sql, [id]);
    return results.length > 0 ? (results[0] as Notification) : null;
  }

  static async markPerformanceReminderViewed(
    userId: string,
    month: string,
    scope: 'employee_summary' | 'manager_scoring' | 'performance' = 'performance',
  ): Promise<number> {
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      let count = 0;
      for (const [id, notification] of memoryStore.notifications.entries()) {
        if (notification.userId !== userId) continue;
        if (!['reminder', 'deadline'].includes(notification.type)) continue;
        const text = `${notification.title || ''} ${notification.content || ''} ${notification.link || ''}`;
        if (!text.includes(month)) continue;
        const scopeMatched = scope === 'employee_summary'
          ? /工作总结|employee\/summary/.test(text)
          : scope === 'manager_scoring'
            ? /评分|打分|manager\/dashboard/.test(text)
            : /绩效|工作总结|评分|打分|employee\/summary|manager\/dashboard/.test(text);
        if (!scopeMatched) continue;
        if (!notification.read) count++;
        notification.read = true;
        notification.readAt = notification.readAt || new Date();
        memoryStore.notifications.set(id, notification);
      }
      return count;
    }

    await NotificationModel.ensureReadAtColumn();

    const scopeClause = scope === 'employee_summary'
      ? `AND (link LIKE '/employee/summary%' OR title LIKE '%工作总结%' OR content LIKE '%工作总结%')`
      : scope === 'manager_scoring'
        ? `AND (link LIKE '/manager/dashboard%' OR title LIKE '%评分%' OR title LIKE '%打分%' OR content LIKE '%评分%' OR content LIKE '%打分%')`
        : `AND (
            link LIKE '/employee/summary%'
            OR link LIKE '/manager/dashboard%'
            OR title LIKE '%绩效%'
            OR title LIKE '%工作总结%'
            OR title LIKE '%评分%'
            OR title LIKE '%打分%'
            OR content LIKE '%绩效%'
            OR content LIKE '%工作总结%'
            OR content LIKE '%评分%'
            OR content LIKE '%打分%'
          )`;
    const sql = `
      UPDATE notifications
      SET read = true, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
      WHERE user_id = $1
        AND type IN ('reminder', 'deadline')
        AND (
          link LIKE $2
          OR title LIKE $3
          OR content LIKE $3
        )
        ${scopeClause}
    `;
    const result = await query(sql, [userId, `%month=${month}%`, `%${month}%`]);
    return (result as any).rowCount || 0;
  }

  // 删除旧通知（超过30天）
  static async deleteOldNotifications(days: number = 30): Promise<number> {
    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - days);
      const beforeCount = memoryStore.notifications.size;
      for (const [id, notification] of memoryStore.notifications.entries()) {
        if (notification.createdAt <= cutoffDate) {
          memoryStore.notifications.delete(id);
        }
      }
      return beforeCount - memoryStore.notifications.size;
    }

    const safeDays = Math.max(1, Math.min(3650, Number.isFinite(Number(days)) ? Math.floor(Number(days)) : 30));
    const sql = `
      DELETE FROM notifications
      WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')
    `;
    
    const result = await query(sql, [safeDays]);
    return (result as any).rowCount || 0;
  }

  static async deletePerformanceRelated(month?: string): Promise<number> {
    const isPerformanceNotification = (notification: Notification) => {
      const link = notification.link || '';
      const title = notification.title || '';
      const content = notification.content || '';
      const performanceRelated =
        link.startsWith('/employee/summary') ||
        link === '/manager/dashboard' ||
        title.includes('绩效') ||
        title.includes('工作总结') ||
        title.includes('评分') ||
        content.includes('绩效') ||
        content.includes('工作总结') ||
        content.includes('评分');
      if (!performanceRelated) return false;
      if (!month) return true;
      return link.includes(`month=${month}`) || title.includes(month) || content.includes(month);
    };

    if (USE_MEMORY_DB) {
      if (!memoryStore.notifications) {
        memoryStore.notifications = new Map();
      }
      const beforeCount = memoryStore.notifications.size;
      for (const [id, notification] of memoryStore.notifications.entries()) {
        if (isPerformanceNotification(notification)) {
          memoryStore.notifications.delete(id);
        }
      }
      return beforeCount - memoryStore.notifications.size;
    }

    const performancePredicate = `
      (
        link LIKE '/employee/summary%'
        OR link = '/manager/dashboard'
        OR title LIKE '%绩效%'
        OR title LIKE '%工作总结%'
        OR title LIKE '%评分%'
        OR content LIKE '%绩效%'
        OR content LIKE '%工作总结%'
        OR content LIKE '%评分%'
      )
    `;

    const params: any[] = [];
    let sql = `DELETE FROM notifications WHERE ${performancePredicate}`;
    if (month) {
      params.push(`%month=${month}%`, `%${month}%`);
      sql += `
        AND (
          link LIKE $1
          OR title LIKE $2
          OR content LIKE $2
        )
      `;
    }

    const result = await query(sql, params);
    return (result as any).affectedRows ?? (result as any).rowCount ?? 0;
  }
}
