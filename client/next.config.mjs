/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    const backend = process.env.API_BACKEND_URL?.replace(/\/+$/, '')
    if (backend) {
      return [{ source: '/api/:path*', destination: `${backend}/api/:path*` }]
    }
    return process.env.NODE_ENV === 'development'
      ? [{ source: '/api/:path*', destination: 'http://127.0.0.1:5000/api/:path*' }]
      : []
  },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
