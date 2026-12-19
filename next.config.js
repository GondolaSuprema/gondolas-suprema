/** @type {import('next').NextConfig} */
const nextConfig = {
  images: { unoptimized: true },
  // Expoe o SHA do commit pro client (auto-reload em App.jsx)
  env: {
    NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA || "dev",
  },
  // /kart = protótipo do cronômetro de kart (página estática em public/kart/index.html)
  async rewrites() {
    return [{ source: '/kart', destination: '/kart/index.html' }];
  },
  async headers() {
    return [
      {
        source: '/:path((?!_next/static).*)',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }],
      },
    ];
  },
};
module.exports = nextConfig;
