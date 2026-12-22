import { api } from "@/lib/api.client";

export async function upload(file: File, scan: File) {
  // #region upload
  const document = await api.documents.upload({ title: "Contract", file, attachments: [scan] });
  console.log(document.id, document.size);
  // #endregion
  return document;
}

export async function download(id: string) {
  // #region download
  const { blob, filename, contentType } = await api.documents.download(id);
  // #endregion
  return { content: await blob.text(), filename, contentType };
}

export async function roundTrip() {
  const { id, ...rest } = await upload(new File(["hello"], "contract.pdf"), new File(["scan"], "scan.png"));
  return { ...rest, ...(await download(id)) };
}

export async function missing() {
  const result = await api.documents.download.safe("0");
  return result.ok ? "no error" : [result.error.code, result.error.status];
}

export async function tooLarge() {
  const file = new File([new Uint8Array(5 * 1024 * 1024)], "large.bin");
  const result = await api.documents.upload.safe({ title: "Large", file });
  return result.ok ? "no error" : result.error.code;
}
