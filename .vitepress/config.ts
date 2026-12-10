import { defineConfig } from 'vitepress'
import { registerGitHubLinkRewriter, repository } from './github_links.ts'
import { nav, sidebar } from './navigation.ts'

export default defineConfig({
  srcDir: 'docs',
  outDir: 'docs/.vitepress/dist',
  cacheDir: 'docs/.vitepress/cache',
  title: 'Account Admission',
  description: 'Account admission gates and approval operations for AdonisJS 7 applications.',
  base: '/oss-adonisjs-account-admission/',
  cleanUrls: true,
  lastUpdated: true,
  rewrites: { 'README.md': 'index.md', 'reference/README.md': 'reference/index.md' },
  markdown: { config: registerGitHubLinkRewriter },
  transformPageData(pageData) {
    if (pageData.relativePath.startsWith('reference/api/')) {
      pageData.frontmatter.editLink = false
    }
  },
  themeConfig: {
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repository }],
    editLink: { pattern: `${repository}/edit/main/docs/:path` },
    nav,
    sidebar,
  },
})
