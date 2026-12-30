const makeQR=require('qrcode-generator');
function validUpi(id){
  return typeof id==='string' && id.length<=128 && /^[\w.-]+@[\w.-]+$/.test(id);
}
function payment(id) {
  if(!validUpi(id))return {};
  const uri='upi://pay?'+new URLSearchParams({pa:id,pn:'UniqueStream',cu:'INR'});
  const image=makeQR(0,'M');
  image.addData(uri);
  image.make();
  return {uri,qr:image.createDataURL(6,24)};
}
module.exports={validUpi,payment};
