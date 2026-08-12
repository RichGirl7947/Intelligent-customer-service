export type CustomerTier = 'standard' | 'gold' | 'platinum';
export type OrderStatus = 'processing' | 'shipped' | 'delivered' | 'refund_pending' | 'refunded';
export type TicketStatus = 'open' | 'in_progress' | 'resolved';
export type TicketPriority = 'normal' | 'high' | 'urgent';

export interface Customer {
  id: string;
  name: string;
  tier: CustomerTier;
  joinedAt: string;
}

export interface OrderItem {
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface Order {
  id: string;
  customerId: string;
  status: OrderStatus;
  createdAt: string;
  deliveredAt?: string;
  total: number;
  trackingNumber?: string;
  items: OrderItem[];
}

export interface SupportTicket {
  id: string;
  customerId: string;
  orderId?: string;
  category: 'logistics' | 'refund' | 'product' | 'account' | 'other';
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  createdAt: string;
}

export interface RefundEligibility {
  eligible: boolean;
  orderId: string;
  reason: string;
  refundAmount?: number;
  nextAction: 'request_refund' | 'create_ticket' | 'none';
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

export class CustomerServiceStore {
  private customers = new Map<string, Customer>();
  private orders = new Map<string, Order>();
  private tickets = new Map<string, SupportTicket>();
  private nextTicketNumber = 1;

  constructor() {
    this.seed();
  }

  private seed(): void {
    const customers: Customer[] = [
      { id: 'cust_001', name: '小明', tier: 'gold', joinedAt: '2024-03-12' },
      { id: 'cust_002', name: '李华', tier: 'standard', joinedAt: '2025-09-08' },
    ];
    for (const customer of customers) this.customers.set(customer.id, customer);

    const orders: Order[] = [
      {
        id: 'SO20260808001',
        customerId: 'cust_001',
        status: 'delivered',
        createdAt: daysAgo(5),
        deliveredAt: daysAgo(2),
        total: 399,
        trackingNumber: 'SF1234567890',
        items: [{ name: '降噪蓝牙耳机', quantity: 1, unitPrice: 399 }],
      },
      {
        id: 'SO20260809002',
        customerId: 'cust_001',
        status: 'shipped',
        createdAt: daysAgo(1),
        total: 129,
        trackingNumber: 'YT9876543210',
        items: [{ name: '机械键盘腕托', quantity: 1, unitPrice: 129 }],
      },
      {
        id: 'SO20260720003',
        customerId: 'cust_001',
        status: 'delivered',
        createdAt: daysAgo(22),
        deliveredAt: daysAgo(18),
        total: 89,
        items: [{ name: 'USB-C 扩展坞', quantity: 1, unitPrice: 89 }],
      },
      {
        id: 'SO20260808099',
        customerId: 'cust_002',
        status: 'delivered',
        createdAt: daysAgo(4),
        deliveredAt: daysAgo(1),
        total: 599,
        items: [{ name: '智能手表', quantity: 1, unitPrice: 599 }],
      },
    ];
    for (const order of orders) this.orders.set(order.id, order);
  }

  getCustomer(customerId: string): Customer | undefined {
    const customer = this.customers.get(customerId);
    return customer ? { ...customer } : undefined;
  }

  listOrders(customerId: string, status?: OrderStatus): Order[] {
    return Array.from(this.orders.values())
      .filter(order => order.customerId === customerId && (!status || order.status === status))
      .map(order => ({ ...order, items: order.items.map(item => ({ ...item })) }));
  }

  getOrder(customerId: string, orderId: string): Order | undefined {
    const order = this.orders.get(orderId);
    if (!order || order.customerId !== customerId) return undefined;
    return { ...order, items: order.items.map(item => ({ ...item })) };
  }

  checkRefundEligibility(customerId: string, orderId: string): RefundEligibility {
    const order = this.orders.get(orderId);
    if (!order || order.customerId !== customerId) {
      return {
        eligible: false,
        orderId,
        reason: '订单不存在或不属于当前客户',
        nextAction: 'none',
      };
    }

    if (order.status === 'refund_pending' || order.status === 'refunded') {
      return {
        eligible: false,
        orderId,
        reason: order.status === 'refund_pending' ? '退款申请正在处理中' : '订单已经退款',
        nextAction: 'none',
      };
    }

    if (order.status === 'processing') {
      return {
        eligible: true,
        orderId,
        reason: '订单尚未发货，可以申请全额退款',
        refundAmount: order.total,
        nextAction: 'request_refund',
      };
    }

    if (order.status === 'shipped') {
      return {
        eligible: false,
        orderId,
        reason: '订单已经发货，需要客服核实物流状态后处理',
        nextAction: 'create_ticket',
      };
    }

    if (order.status === 'delivered' && order.deliveredAt) {
      const deliveredDays = Math.floor(
        (Date.now() - new Date(order.deliveredAt).getTime()) / (24 * 60 * 60 * 1000),
      );
      if (deliveredDays <= 7) {
        return {
          eligible: true,
          orderId,
          reason: `订单签收 ${deliveredDays} 天，符合七天无理由退款期限`,
          refundAmount: order.total,
          nextAction: 'request_refund',
        };
      }
    }

    return {
      eligible: false,
      orderId,
      reason: '订单已超过七天无理由退款期限，建议创建售后工单人工审核',
      nextAction: 'create_ticket',
    };
  }

  requestRefund(
    customerId: string,
    orderId: string,
    reason: string,
  ): { success: boolean; message: string; refundAmount?: number } {
    const eligibility = this.checkRefundEligibility(customerId, orderId);
    if (!eligibility.eligible) {
      return { success: false, message: eligibility.reason };
    }

    const order = this.orders.get(orderId)!;
    order.status = 'refund_pending';
    return {
      success: true,
      message: `退款申请已提交，原因：${reason}。预计 1-3 个工作日完成审核。`,
      refundAmount: eligibility.refundAmount,
    };
  }

  createTicket(
    customerId: string,
    input: Omit<SupportTicket, 'id' | 'customerId' | 'status' | 'createdAt'>,
  ): SupportTicket {
    if (input.orderId && !this.getOrder(customerId, input.orderId)) {
      throw new Error('订单不存在或不属于当前客户');
    }

    const ticket: SupportTicket = {
      ...input,
      id: `TK${String(this.nextTicketNumber++).padStart(6, '0')}`,
      customerId,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    this.tickets.set(ticket.id, ticket);
    return { ...ticket };
  }

  listTickets(customerId: string): SupportTicket[] {
    return Array.from(this.tickets.values())
      .filter(ticket => ticket.customerId === customerId)
      .map(ticket => ({ ...ticket }));
  }
}
