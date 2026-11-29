use proc_macro::TokenStream;
use quote::quote;
use syn::DeriveInput;

pub fn generate_emitdata(ast: &DeriveInput) -> Result<TokenStream, syn::Error> {
    match ast.data {
        syn::Data::Enum(_) => {
            let enum_name = &ast.ident;
            let (impl_generics, type_generics, where_clause) = ast.generics.split_for_impl();

            let expanded = quote! {
                impl #impl_generics TraitForEmitData for #enum_name #type_generics #where_clause {}
            };

            Ok(TokenStream::from(expanded))
        }
        _ => Err(syn::Error::new_spanned(
            &ast.ident,
            "#[derive(TraitForEmitData)] is only defined for enum, not for struct or unions, etc.",
        )),
    }
}
