// Salvar um arquivo de texto no aparelho. No celular isso ainda não existe neste aplicativo
// (depende de módulos de arquivo que não foram testados em aparelho de verdade).
export const canDownload = false;

export function downloadText(_name: string, _text: string, _type: string): boolean {
  return false;
}
