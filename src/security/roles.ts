export type Role = 'owner' | 'collaborator' | 'guest';

export interface UserIdentity {
  id: string;
  name: string;
  role: Role;
}

const TOOL_ACCESS: Record<Role, { allow: string[] | '*'; deny: string[] }> = {
  owner: {
    allow: '*',
    deny: [],
  },
  collaborator: {
    allow: '*',
    deny: ['bash'],
  },
  guest: {
    allow: [
      'get_customer_profile',
      'list_my_orders',
      'get_order_detail',
      'check_refund_eligibility',
      'request_refund',
      'create_support_ticket',
      'list_my_tickets',
      'search_service_policy',
      'rag_search',
    ],
    deny: [],
  },
};

export function canUseTool(role: Role, toolName: string): boolean {
  const access = TOOL_ACCESS[role];
  if (access.deny.includes(toolName)) return false;
  if (access.allow === '*') return true;
  return access.allow.includes(toolName);
}

export function filterToolsForRole(toolNames: string[], role: Role): string[] {
  return toolNames.filter(name => canUseTool(role, name));
}
