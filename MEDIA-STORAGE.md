# Media in production: one URL, two places bytes can live

The upload path worked and the serving path did not, and that asymmetry is what
breaks on a real host: photos land somewhere and nothing hands them back.

## The shape the client sees, and will keep seeing

```
POST /media            multipart/form-data, field "file"
  -> 201 { media: { id, url: "/uploads/<file>", filename, mimeType, size, createdAt } }

GET /uploads/<file>    200, the bytes, with Content-Type, Cache-Control and Range
```

`url` is always `/uploads/<file>`. It never becomes a bucket hostname, a signed
URL or a CDN address, so the Android client does not change when the bytes move.
A post stores that string in `media_url` and the app draws it.

## How it works

`src/services/storage.js` is the seam. Routes never touch a filesystem and never
call a bucket; they call `storage.save`, `storage.remove` and `storage.read`, and
the driver decides where bytes go.

| Driver | `STORAGE_DRIVER` | Bytes live in | Served by |
| --- | --- | --- | --- |
| Local volume | `local` (default) | `UPLOAD_DIR` | the server, streaming the file |
| Object store | `bucket` | any S3-compatible bucket | the server, streaming from the bucket |

`GET /uploads/:key` asks the driver for the bytes and pipes them to the client.
For the bucket driver the server signs its own GET with SigV4 and streams the
response through, so the client still talks to this host. That costs egress on
the server instead of the bucket; for this size of app it is the right trade,
and it means one URL shape works either way. No presigned URLs, no second upload
path, no client-side upload code.

Range requests are honoured in both drivers, which is what makes video seeking
work on Android.

## Configuration

Local volume, the default and what a single-machine host uses:

```
UPLOAD_DIR=/data/uploads
STORAGE_DRIVER=local
```

Object store:

```
STORAGE_DRIVER=bucket
MEDIA_BUCKET=orbis-media
MEDIA_BUCKET_ENDPOINT=https://<account>.r2.cloudflarestorage.com
MEDIA_BUCKET_REGION=auto
MEDIA_BUCKET_KEY=...
MEDIA_BUCKET_SECRET=...
MEDIA_BUCKET_PATH_STYLE=true
```

A half-configured bucket stops the server at boot with the missing variable
names. It does not start, serve, and then lose the first photo.

## What is proved, and what is not

`npm run test:storage` (31 checks) proves, against a running server:

- upload then `GET /uploads/<file>` returns byte-identical bytes, the uploaded
  Content-Type, a cacheable response, and `Accept-Ranges`;
- a Range request returns 206 with exactly the asked slice and a correct
  `Content-Range`;
- a missing file is a 404 in JSON, and `../../etc/passwd` does not escape the
  upload directory;
- deleting the media row deletes the object and the URL 404s afterwards;
- with `STORAGE_DRIVER=bucket` pointed at a stand-in HTTP origin: the upload is
  signed, nothing is written to the volume, the object appears in the bucket,
  `GET /uploads/<file>` streams it back byte-identical, Range works through the
  proxy, and delete removes the object;
- with a half-configured bucket the server refuses to start, names the missing
  variables, and writes nothing to the volume.

Proved by breaking it: making the bucket driver's `read` return "missing" fails
exactly five checks (serving, bytes, content-type, Range status, Range slice),
and restoring it returns 31 of 31.

Not proved: any real object store. The stand-in origin implements the verbs this
code uses and ignores signatures, so the signing is exercised but not verified
against R2's own check. Nothing has been uploaded from a phone, and no bucket
exists to upload to.

## Which to choose on the host

- **Volume (`local`)**: simplest, no extra account, no egress bill, and the
  bucket never sees the user's photos. Needs the volume to be big enough for
  media plus the database, and media is 363.7 MB of content before any user
  uploads. On Fly that is a volume sized in GB; at $0.15/GB-month a 1 GB volume
  is $0.15.
- **Bucket (`bucket`)**: media outlives the machine, so a redeploy or a second
  instance does not lose photos, and disk on the host stays small. Needs an
  account and credentials, and egress is billed by the provider.

Either way the client code is identical, and switching later is an environment
change plus copying existing files once.
