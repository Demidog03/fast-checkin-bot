/** @type {import('next').NextConfig} */
const nextConfig = {
  // mongoose не должен бандлиться — оставляем его внешним для серверных модулей
  experimental: {
    serverComponentsExternalPackages: ["mongoose"],
  },
};

export default nextConfig;
