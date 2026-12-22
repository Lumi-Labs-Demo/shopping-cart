import { Worker } from '@notionhq/workers'
const worker = new Worker()
export default worker
worker.customBlock('groceryGlass', {
  path: './blocks/hello-world', command: 'npx vite build', output: 'dist',
  name: 'Grocery list', description: 'A simple grocery list with a searchable archive.',
  icon: { type: 'emoji', emoji: '🛒' }, slashCommand: 'grocery-list', version: 1,
  grants: [
    { action: 'page.read', resource: 'data_source:groceries' },
    { action: 'page.insert', resource: 'data_source:groceries' },
    { action: 'page.update', resource: 'data_source:groceries' },
  ],
  dataSources: { groceries: { name: 'Grocery List', properties: {
    name: { name: 'Item', type: 'title' }, done: { name: 'Checked', type: 'checkbox' },
    archived: { name: 'Archived', type: 'checkbox' }, archivedAt: { name: 'Archived at', type: 'date' },
    addedAt: { name: 'Added at', type: 'created_time' }
  } } }
})
