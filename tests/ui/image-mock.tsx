import { type ImgHTMLAttributes } from "react";

// Browser fixture for the native-image behavior of Next's unoptimized image component.
export default function Image({ unoptimized: _unoptimized, ...props }: ImgHTMLAttributes<HTMLImageElement> & { unoptimized?: boolean }) {
  void _unoptimized;
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} alt={props.alt ?? ""} />;
}
