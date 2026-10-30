import type { Metadata } from 'next';
export const metadata: Metadata = { title: '漫匣 · 本地漫画阅读器', description: '本地漫画阅读与跨设备进度同步', icons: { icon: '/icon.svg' } };
export default function RootLayout({ children }: { children: React.ReactNode }) { return <html lang="zh-CN"><body>{children}</body></html>; }
