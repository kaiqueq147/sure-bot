// Tipos mínimos do pacote `qrcode` (sem @types no projeto): só o que o bot usa.
declare module 'qrcode' {
  const QRCode: {
    toString(text: string, opts: { type: 'svg'; margin?: number; errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'; color?: { dark?: string; light?: string } }): Promise<string>;
  };
  export default QRCode;
}
