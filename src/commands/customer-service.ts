import type { CustomerServiceStore } from '../customer-service/store.js';
import type { CommandHandler } from './index.js';

export function createCustomerServiceCommands(
  store: CustomerServiceStore,
  getCustomerId: () => string,
): CommandHandler[] {
  return [
    (cmd) => {
      if (cmd !== '/customer') return false;
      const customer = store.getCustomer(getCustomerId());
      if (!customer) {
        console.log('\n[客服] 当前客户身份无效\n');
      } else {
        console.log(`\n[客户] ${customer.name} (${customer.id}) · ${customer.tier} 会员\n`);
      }
      return true;
    },
    (cmd) => {
      if (cmd !== '/orders') return false;
      const orders = store.listOrders(getCustomerId());
      console.log(`\n[订单] 共 ${orders.length} 笔`);
      for (const order of orders) {
        console.log(`  ${order.id} · ${order.status} · ¥${order.total}`);
      }
      console.log('');
      return true;
    },
    (cmd) => {
      if (cmd !== '/tickets') return false;
      const tickets = store.listTickets(getCustomerId());
      console.log(`\n[工单] 共 ${tickets.length} 笔`);
      for (const ticket of tickets) {
        console.log(`  ${ticket.id} · ${ticket.category} · ${ticket.status}`);
      }
      console.log('');
      return true;
    },
  ];
}
