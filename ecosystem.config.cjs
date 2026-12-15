// PM2 process file for a VPS (CloudPanel, or any Linux server behind Nginx).
// Start:  pm2 start ecosystem.config.cjs      Reload:  pm2 reload hpg-pg
// Settings come from the .env file in this folder (PORT, PUBLIC_APP_URL, secrets, ...).
// See docs/DEPLOY_CLOUDPANEL.md.
module.exports = {
  apps: [
    {
      name: 'hpg-pg',
      script: 'scripts/start-render.js', // starts the payment API (private) and the Next.js web app (public)
      node_args: '--env-file=.env',
      cwd: __dirname,
      // One process only: SQLite allows one writer and payment confirmation timers live in memory.
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_restarts: 20,
      restart_delay: 3000,
      kill_timeout: 8000, // the launcher waits up to 3 s for its children to stop
      max_memory_restart: '800M',
      time: true,
      env: {
        NODE_ENV: 'production',
        // Next.js listens on loopback only; Nginx is the one public entry point.
        HPG_PUBLIC_BIND_HOST: '127.0.0.1'
      }
    }
  ]
};
