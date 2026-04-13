import './globals.css';

export const metadata = {
  title: 'Job Autopilot',
  description: 'Automatiza tus postulaciones de trabajo',
  charset: 'utf-8',
};

export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}