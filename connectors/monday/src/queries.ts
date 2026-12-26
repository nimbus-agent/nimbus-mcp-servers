/** The GraphQL documents. Every value a caller gives goes in a variable. */

/** What is read of a column's value. `column_values` needs CALCULATED for rollup columns. */
const COLUMN_VALUE = `
  id type text value
  ... on StatusValue { label_id: index label is_done }
  ... on BatteryValue { battery_value { key count } }
  ... on PeopleValue { persons_and_teams { id kind } }
  ... on DateValue { date time }
  ... on TimelineValue { from to }
`;

const BOARD_ROW = "id name description state board_kind type hierarchy_type url items_count";

const ITEM_ROW =
  "id name url state created_at updated_at board { id } group { id title } parent_item { id }";

export const BOARD_LIST = `
  query ($limit: Int!, $page: Int!) {
    boards(limit: $limit, page: $page, state: active) { ${BOARD_ROW} }
  }
`;

export const BOARD_GET = `
  query ($ids: [ID!]) {
    boards(ids: $ids, state: all) {
      ${BOARD_ROW}
      groups { id title archived }
      columns { id title type description archived settings }
    }
  }
`;

export const ITEM_PAGE = `
  query ($ids: [ID!], $limit: Int!, $query: ItemsQuery) {
    boards(ids: $ids) {
      items_page(limit: $limit, query_params: $query) { cursor items { ${ITEM_ROW} } }
    }
  }
`;

export const NEXT_ITEM_PAGE = `
  query ($cursor: String!, $limit: Int!) {
    next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${ITEM_ROW} } }
  }
`;

export const ITEM_GET = `
  query ($ids: [ID!]) {
    items(ids: $ids) {
      ${ITEM_ROW}
      board { name }
      creator { id name }
      subitems { id board { id } }
      column_values(capabilities: [CALCULATED]) { ${COLUMN_VALUE} column { title settings } }
      updates(limit: 20) { id text_body created_at creator { id name } }
    }
  }
`;

/** One item with the columns a write is about. */
export const ITEM_BEFORE = `
  query ($ids: [ID!], $columnIds: [String!]) {
    items(ids: $ids) {
      id name
      board { id name }
      column_values(ids: $columnIds, capabilities: [CALCULATED]) {
        ${COLUMN_VALUE} column { title settings }
      }
    }
  }
`;

export const USERS_BY_NAME = `
  query ($name: String, $limit: Int) { users(name: $name, limit: $limit) { id name email } }
`;

export const USERS_BY_EMAIL = `
  query ($emails: [String!], $limit: Int) {
    users(emails: $emails, limit: $limit) { id name email }
  }
`;

export const CREATE_ITEM = `
  mutation ($boardId: ID!, $name: String!, $groupId: String) {
    create_item(board_id: $boardId, item_name: $name, group_id: $groupId) { id name url }
  }
`;

export const CREATE_UPDATE = `
  mutation ($itemId: ID, $body: String!) {
    create_update(item_id: $itemId, body: $body) { id created_at }
  }
`;

/** What a column write answers with: the item's name and the written column as it now is. */
const WRITTEN = `id name column_values(ids: [$columnId], capabilities: [CALCULATED]) { ${COLUMN_VALUE} }`;

/** For a plain string: the name, a text, long text or date column, or emptying the people column. */
export const CHANGE_SIMPLE_VALUE = `
  mutation ($boardId: ID!, $itemId: ID, $columnId: String!, $value: String) {
    change_simple_column_value(
      board_id: $boardId, item_id: $itemId, column_id: $columnId, value: $value
    ) { ${WRITTEN} }
  }
`;

/** For a JSON value: a status label id or a people list. Never creates a label. */
export const CHANGE_VALUE = `
  mutation ($boardId: ID!, $itemId: ID, $columnId: String!, $value: JSON!) {
    change_column_value(
      board_id: $boardId, item_id: $itemId, column_id: $columnId, value: $value
    ) { ${WRITTEN} }
  }
`;
