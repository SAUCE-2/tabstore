# Sync bucket setup

TabStore syncs your collections, folders and settings through **your own** S3-compatible bucket. Sync is optional and off by default.

Before you start:

- **Keep the bucket private** (block all public access).
- **No CORS rules are needed.** TabStore asks your browser for host permission to the endpoint you enter, so it doesn't need bucket CORS configuration.
- **Path-style URLs are always used** (`<endpoint>/<bucket>/<key>`), which Cloudflare R2, AWS S3, Backblaze B2 and MinIO all accept without extra settings.
- **Minimal permissions:** TabStore only uses `ListBucket`, `GetObject` and `PutObject`.
- **Encryption:** without a passphrase, collections, folders and settings are uploaded as plain JSON. Set an encryption passphrase in TabStore to encrypt them in your browser (AES-256-GCM) before upload.

## TabStore sync fields

| Field | What to enter |
| --- | --- |
| Endpoint | Your provider's S3 API endpoint URL, starting with `https://` (or `http://` for a local server). |
| Region | The bucket's region, or `auto` for Cloudflare R2. |
| Bucket | The exact bucket name. |
| Folder | Key prefix inside the bucket (default: `tabstore/`). |
| Access key ID | Your API / IAM access key ID. |
| Secret access key | The matching secret key. It stays in browser storage and only signs requests. |

---

## Cloudflare R2

Cloudflare R2 offers a free tier with no egress fees. Cloudflare may require a payment method to enable R2.

Official docs: [Create a bucket](https://developers.cloudflare.com/r2/buckets/create-buckets/) · [R2 API tokens](https://developers.cloudflare.com/r2/api/tokens/)

1. In the Cloudflare dashboard, open **R2 Object Storage** and create a bucket (for example `tabstore`). Leave public access disabled.
2. Open **Manage R2 API Tokens** and create an **Account API token**:
   - **Permissions:** Object Read & Write
   - **Specify bucket(s):** apply to your TabStore bucket only
3. Copy the **Access Key ID**, **Secret Access Key** and the **S3 API endpoint** (`https://<account-id>.r2.cloudflarestorage.com`).
4. In TabStore, choose **Cloudflare R2** (region `auto`), enter the endpoint, bucket name and keys, and click **Test connection**.

---

## AWS S3

Official docs: [Creating a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html) · [IAM access keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html)

1. In the AWS Management Console, open **S3** and create a bucket in your chosen region (for example `eu-west-2` or `us-east-1`). Keep **Block all public access** enabled.
2. Open **IAM → Policies → Create policy** (JSON) and create a policy scoped to that bucket. Replace `YOUR-BUCKET` with your bucket name:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": ["arn:aws:s3:::YOUR-BUCKET"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": ["arn:aws:s3:::YOUR-BUCKET/*"]
    }
  ]
}
```

3. Open **IAM → Users → Create user** (don't use your root account), choose **Attach policies directly** and attach the policy you created.
4. Open the new user, go to **Security credentials → Create access key**, pick **Application running outside AWS** (or **Other**) and copy the **Access key** and **Secret access key**.
5. In TabStore, choose **AWS S3**, enter `https://s3.<region>.amazonaws.com` as the endpoint and `<region>` as the region, enter the bucket and keys, and click **Test connection**.

---

## Backblaze B2

Backblaze B2 provides an S3-compatible API and a free storage tier (watch API request caps if you sync very frequently).

Official docs: [S3-compatible API](https://www.backblaze.com/docs/cloud-storage-s3-compatible-api)

1. In the Backblaze dashboard, open **Buckets → Create a Bucket**, set **Files in Bucket are** to **Private**, and create the bucket.
2. Copy the bucket name and its **Endpoint** (for example `s3.us-west-004.backblazeb2.com`). The region is the middle segment (for example `us-west-004`).
3. Open **Application Keys → Add a New Application Key**:
   - **Allow access to Bucket(s):** select your TabStore bucket
   - **Type of Access:** Read and Write
4. Copy `keyID` (Access key ID) and `applicationKey` (Secret access key).
5. In TabStore, choose **Backblaze B2**, enter `https://<endpoint>` (for example `https://s3.us-west-004.backblazeb2.com`), set **Region** to match the endpoint (for example `us-west-004`), enter the bucket and keys, and click **Test connection**.

---

## MinIO / Other

Official docs: [MinIO documentation](https://min.io/docs/minio/linux/index.html)

1. Create a private bucket on your MinIO or S3-compatible server.
2. Create an access key and secret key with list, read and write access to that bucket.
3. In TabStore, choose **MinIO / Other**:
   - **Endpoint:** the full server URL, including scheme and port if non-standard (for example `https://minio.example.com` or `http://127.0.0.1:9000` for a local instance). Use `https://` for any server not on your own machine.
   - **Region:** match your server's configured region (usually `us-east-1`).
   - Enter the bucket name and keys, then click **Test connection**.

---

## Syncing another browser

1. Open TabStore's setup guide or Options on the second browser.
2. Enter the same **Endpoint**, **Region**, **Bucket**, **Folder** and credentials.
3. If you set an encryption passphrase on the first browser, enter the same passphrase to unlock and sync.

## Troubleshooting

- **`NoSuchBucket`:** check the bucket name and confirm the endpoint matches the account or region where the bucket lives.
- **`AccessDenied` / `403`:** check that the key has `ListBucket` on the bucket and `GetObject` / `PutObject` on `bucket/*`, and that the region matches the endpoint.
- **Permission prompt dismissed:** click **Test connection** or **Save** again so the browser can prompt for host permission to your endpoint.
